// Trading Labs bridge: a NinjaTrader 8 add-on that passes bars, fills and orders between NinjaTrader and the
// Trading Labs connector running on the same computer. It decides nothing about trading.
//
// Install: copy to Documents\NinjaTrader 8\bin\Custom\AddOns\ then, in NinjaTrader, New > NinjaScript Editor > F5.
//
// It listens on 127.0.0.1 only and needs the token it writes to Documents\NinjaTrader 8\TradingLabs.token.
// One backup of its own: if the connector goes silent and the flat-by time it was given passes, it flattens the
// instrument (that includes any position you opened by hand in the same instrument on that account).

#region Using declarations
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using NinjaTrader.Cbi;
using NinjaTrader.Data;
using NinjaTrader.NinjaScript;
#endregion

namespace NinjaTrader.NinjaScript.AddOns
{
	public class TradingLabsBridge : AddOnBase
	{
		private const int Port = 36987;
		private const string Prefix = "tl-";                 // every order the connector names starts with this
		private static TradingLabsServer server;

		protected override void OnStateChange()
		{
			if (State == State.SetDefaults)
			{
				Name = "TradingLabsBridge";
				Description = "Connects the Trading Labs connector on this computer.";
			}
			else if (State == State.Terminated)
			{
				if (server != null) { server.Stop(); server = null; }
				return;
			}
			if (server == null)
			{
				server = new TradingLabsServer(Port, Prefix);
				server.Start();
			}
		}
	}

	internal class TradingLabsServer
	{
		private readonly int port;
		private readonly string prefix;
		private readonly object writeLock = new object();
		private readonly Dictionary<string, Order> orders = new Dictionary<string, Order>();
		private TcpListener listener;
		private Thread thread;
		private Timer timer;
		private StreamWriter writer;
		private Account account;
		private Instrument instrument;
		private BarsRequest bars;
		private int forming = -1;                            // index of the bar still being built
		private long flatAtMs;
		private DateTime lastPing = DateTime.UtcNow;
		private bool flattened;
		private volatile bool stopping;
		private string token;

		public TradingLabsServer(int port, string prefix)
		{
			this.port = port;
			this.prefix = prefix;
		}

		public void Start()
		{
			try
			{
				string file = Path.Combine(NinjaTrader.Core.Globals.UserDataDir, "TradingLabs.token");
				if (!File.Exists(file))
					File.WriteAllText(file, Guid.NewGuid().ToString("N"));
				token = File.ReadAllText(file).Trim();
				listener = new TcpListener(IPAddress.Loopback, port);
				listener.Start();
				thread = new Thread(Listen) { IsBackground = true };
				thread.Start();
				timer = new Timer(Tick, null, 1000, 1000);
				Log("listening on 127.0.0.1:" + port);
			}
			catch (Exception e) { Log("could not start: " + e.Message); }
		}

		public void Stop()
		{
			stopping = true;
			if (timer != null) timer.Dispose();
			Unsubscribe();
			if (listener != null) listener.Stop();
		}

		private static void Log(string text)
		{
			NinjaTrader.Code.Output.Process("TradingLabs: " + text, PrintTo.OutputTab1);
		}

		// ---------------------------------------------------------------- connection
		private void Listen()
		{
			while (!stopping)
			{
				try
				{
					using (TcpClient client = listener.AcceptTcpClient())
					using (NetworkStream stream = client.GetStream())
					using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
					{
						lock (writeLock) writer = new StreamWriter(stream, new UTF8Encoding(false)) { NewLine = "\n", AutoFlush = true };
						bool welcomed = false;
						string line;
						while ((line = reader.ReadLine()) != null)
						{
							string[] f = line.Split('|');
							if (!welcomed)
							{
								if (f[0] != "HELLO" || f.Length < 5 || f[1] != token) { Log("refused a connection with a wrong token"); break; }
								welcomed = true;
								Hello(f[2], f[3], int.Parse(f[4], CultureInfo.InvariantCulture));
							}
							else Command(f);
						}
					}
				}
				catch (Exception e) { if (!stopping) Log("connection ended: " + e.Message); }
				lock (writeLock) writer = null;
				Unsubscribe();
			}
		}

		private void Send(params string[] fields)
		{
			lock (writeLock)
			{
				if (writer == null) return;
				try { writer.WriteLine(string.Join("|", fields)); }
				catch (IOException) { writer = null; }
				catch (ObjectDisposedException) { writer = null; }
			}
		}

		private void Hello(string accountName, string instrumentName, int days)
		{
			lastPing = DateTime.UtcNow;
			lock (Account.All) account = Account.All.FirstOrDefault(a => a.Name == accountName);
			instrument = Instrument.GetInstrument(instrumentName);
			if (account == null) { Send("ERROR", "no account named " + accountName); return; }
			if (instrument == null) { Send("ERROR", "no instrument named " + instrumentName); return; }

			account.ExecutionUpdate += OnExecution;
			account.OrderUpdate += OnOrder;

			// Today's fills of our orders, then the orders still resting, so a restarted connector catches up.
			lock (account.Executions)
				foreach (Execution x in account.Executions)
					if (Ours(x.Order))
						SendFill(x, x.Quantity, x.Price, true);
			List<string> working = new List<string> { "WORKING" };
			lock (account.Orders)
				foreach (Order o in account.Orders)
					if (Ours(o) && o.OrderState != OrderState.Filled && o.OrderState != OrderState.Cancelled && o.OrderState != OrderState.Rejected)
					{
						orders[o.Name] = o;
						working.Add(o.Name);
					}
			Send(working.ToArray());

			NinjaTrader.Core.Globals.RandomDispatcher.BeginInvoke(new Action(() => RequestBars(days)));
		}

		private bool Ours(Order o)
		{
			return o != null && o.Name != null && o.Name.StartsWith(prefix) && o.Instrument.FullName == instrument.FullName;
		}

		// ---------------------------------------------------------------- bars
		private void RequestBars(int days)
		{
			bars = new BarsRequest(instrument, DateTime.Now.AddDays(-days), DateTime.Now);
			bars.BarsPeriod = new BarsPeriod { BarsPeriodType = BarsPeriodType.Minute, Value = 1 };
			bars.TradingHours = TradingHours.Get("Default 24 x 7");       // the connector applies the session hours
			bars.Update += OnBars;
			bars.Request(new Action<BarsRequest, ErrorCode, string>((request, error, message) =>
			{
				if (error != ErrorCode.NoError) { Send("ERROR", "bars request failed: " + message); return; }
				lock (orders)
				{
					int last = request.Bars.Count - 1;                    // the last bar may still be forming
					for (int i = 0; i < last; i++)
						SendBar(request.Bars, i);
					if (last >= 0) Send("OPEN", OpenMs(request.Bars.GetTime(last)), Num(request.Bars.GetOpen(last)));
					forming = last;
					Send("SYNCED");
				}
			}));
		}

		private void OnBars(object sender, BarsUpdateEventArgs e)
		{
			lock (orders)
			{
				if (forming < 0 || e.MaxIndex <= forming) return;
				for (int i = forming; i < e.MaxIndex; i++)
					SendBar(e.BarsSeries, i);
				Send("OPEN", OpenMs(e.BarsSeries.GetTime(e.MaxIndex)), Num(e.BarsSeries.GetOpen(e.MaxIndex)));
				forming = e.MaxIndex;
			}
		}

		private void SendBar(Bars series, int i)
		{
			Send("BAR", OpenMs(series.GetTime(i)), Num(series.GetOpen(i)), Num(series.GetHigh(i)), Num(series.GetLow(i)), Num(series.GetClose(i)));
		}

		private static string Num(double x) { return x.ToString("R", CultureInfo.InvariantCulture); }

		private static long UtcMs(DateTime platformTime)
		{
			DateTime utc = TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(platformTime, DateTimeKind.Unspecified),
				NinjaTrader.Core.Globals.GeneralOptions.TimeZoneInfo);
			return (long)(utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
		}

		// NinjaTrader stamps a bar with the time it closes; the connector wants the time it opens.
		private static string OpenMs(DateTime barTime) { return (UtcMs(barTime) - 60000).ToString(CultureInfo.InvariantCulture); }

		// ---------------------------------------------------------------- orders
		private void Command(string[] f)
		{
			try
			{
				if (f[0] == "PING") { lastPing = DateTime.UtcNow; return; }
				if (f[0] == "FLATAT") { flatAtMs = long.Parse(f[1], CultureInfo.InvariantCulture); flattened = false; return; }
				if (account == null || instrument == null) return;
				if (f[0] == "ORDER") Submit(f);
				else if (f[0] == "CANCEL")
				{
					Order o;
					if (orders.TryGetValue(f[1], out o)) account.Cancel(new[] { o });
				}
			}
			catch (Exception e)
			{
				Log("command failed: " + e.Message);
				if (f.Length > 1) Send("REJECT", f[1], e.Message.Replace('|', ' ').Replace('\n', ' '));
			}
		}

		private void Submit(string[] f)
		{
			// ORDER|name|side|qty|kind|price|oco
			string name = f[1];
			if (!name.StartsWith(prefix)) { Send("REJECT", name, "not a connector order"); return; }
			bool buy = f[2] == "1";
			int qty = int.Parse(f[3], CultureInfo.InvariantCulture);
			double price = f[5] == "" ? 0 : double.Parse(f[5], CultureInfo.InvariantCulture);
			bool entry = name.EndsWith("-entry");
			OrderAction action = buy ? (entry ? OrderAction.Buy : OrderAction.BuyToCover)
				: (entry ? OrderAction.SellShort : OrderAction.Sell);
			OrderType type = f[4] == "market" ? OrderType.Market : f[4] == "limit" ? OrderType.Limit : OrderType.StopMarket;
			Order o = account.CreateOrder(instrument, action, type, OrderEntry.Automated, TimeInForce.Day, qty,
				type == OrderType.Limit ? price : 0, type == OrderType.StopMarket ? price : 0, f[6], name,
				NinjaTrader.Core.Globals.MaxDate, null);
			orders[name] = o;
			account.Submit(new[] { o });
		}

		private void OnOrder(object sender, OrderEventArgs e)
		{
			if (Ours(e.Order) && e.OrderState == OrderState.Rejected)
				Send("REJECT", e.Order.Name, "rejected by NinjaTrader, see its Log tab");
		}

		private void OnExecution(object sender, ExecutionEventArgs e)
		{
			Execution x = e.Execution;
			if (x.Instrument.FullName != instrument.FullName) return;
			SendFill(x, e.Quantity, e.Price, false);
		}

		private void SendFill(Execution x, int quantity, double price, bool replay)
		{
			// A fill that is not ours (placed by hand) is still reported, so the connector stops trading.
			string name = x.Order != null ? x.Order.Name : x.Name;
			Send("FILL", x.ExecutionId, (name ?? "unnamed").Replace('|', ' '), Num(price),
				quantity.ToString(CultureInfo.InvariantCulture), UtcMs(x.Time).ToString(CultureInfo.InvariantCulture),
				replay ? "1" : "0");
		}

		// ---------------------------------------------------------------- once a second
		private void Tick(object state)
		{
			try
			{
				if (account == null || instrument == null) return;
				DateTime now = DateTime.UtcNow;
				long nowMs = (long)(now - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
				if (flatAtMs > 0 && !flattened && nowMs >= flatAtMs + 5000 && (now - lastPing).TotalSeconds > 10)
				{
					flattened = true;
					Log("the connector is silent and it is past the flat-by time: flattening " + instrument.FullName);
					account.Flatten(new[] { instrument });
				}
				int position = 0;
				lock (account.Positions)
					foreach (Position p in account.Positions)
						if (p.Instrument.FullName == instrument.FullName)
							position = p.MarketPosition == MarketPosition.Long ? p.Quantity : p.MarketPosition == MarketPosition.Short ? -p.Quantity : 0;
				double pnl = account.Get(AccountItem.RealizedProfitLoss, Currency.UsDollar)
					+ account.Get(AccountItem.UnrealizedProfitLoss, Currency.UsDollar);
				Send("ACCOUNT", position.ToString(CultureInfo.InvariantCulture), Num(pnl));
			}
			catch (Exception e) { Log("status failed: " + e.Message); }
		}

		// Called when the connector goes away. The account and instrument stay, so the flat-by backup still works.
		private void Unsubscribe()
		{
			if (account != null)
			{
				account.ExecutionUpdate -= OnExecution;
				account.OrderUpdate -= OnOrder;
			}
			if (bars != null)
			{
				bars.Update -= OnBars;
				bars.Dispose();
				bars = null;
			}
			forming = -1;
		}
	}
}
