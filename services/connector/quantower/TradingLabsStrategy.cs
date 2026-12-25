// Trading Labs bridge: a Quantower strategy that passes bars, fills and orders between Quantower and the Trading
// Labs connector running on the same computer. It decides nothing about trading.
//
// It runs on the Quantower Trading Simulator only, and refuses every other account.
// Install: build it with Quantower Algo (Visual Studio) as a strategy, then in Quantower open Strategy Runner,
// pick "Trading Labs bridge", choose the simulator account and the contract, and press Run.
//
// It listens on 127.0.0.1 only and needs the token it writes to Documents\TradingLabs-Quantower.token.
// One backup of its own: if the connector goes silent and the flat-by time it was given passes, it closes the
// position in this contract and cancels its own orders.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using TradingPlatform.BusinessLayer;

namespace TradingLabs
{
	public class TradingLabsStrategy : Strategy
	{
		[InputParameter("Account (Trading Simulator only)")]
		public Account account;

		[InputParameter("Contract")]
		public Symbol symbol;

		[InputParameter("Port")]
		public int port = 36988;

		private const string Prefix = "tl-";                 // every order the connector names starts with this
		private static readonly Regex Simulator = new Regex(@"^Account \([A-Z]{3,5}\)$");

		private readonly object sync = new object();
		private readonly object writeLock = new object();
		private readonly Dictionary<string, string> tagById = new Dictionary<string, string>();     // order id -> tag
		private readonly Dictionary<string, string> groupByTag = new Dictionary<string, string>();  // tag -> OCO group
		private readonly List<Trade> fills = new List<Trade>();
		private readonly Dictionary<Trade, DateTime> unnamed = new Dictionary<Trade, DateTime>();   // fills not yet matched to an order
		private TcpListener listener;
		private Thread thread;
		private Timer timer;
		private TcpClient current;
		private StreamWriter writer;
		private HistoricalData history;
		private DateTime lastBar, lastOpen;
		private long flatAtMs;
		private DateTime lastPing = DateTime.UtcNow;
		private bool flattened;
		private volatile bool stopping;
		private string token;

		public TradingLabsStrategy() : base()
		{
			Name = "Trading Labs bridge";
			Description = "Connects the Trading Labs connector on this computer. Trading Simulator only.";
		}

		protected override void OnRun()
		{
			if (account == null || symbol == null) { Say("choose an account and a contract first", true); Stop(); return; }
			if (!Simulator.IsMatch(account.Name))
			{
				Say("refused: \"" + account.Name + "\" is not a Trading Simulator account. This runs on the simulator only.", true);
				Stop();
				return;
			}
			string file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "TradingLabs-Quantower.token");
			if (!File.Exists(file))
				File.WriteAllText(file, Guid.NewGuid().ToString("N"));
			token = File.ReadAllText(file).Trim();

			stopping = false;
			Core.Instance.TradeAdded += OnTrade;
			Core.Instance.OrderAdded += OnOrder;
			Core.Instance.OrdersHistoryAdded += OnOrderHistory;
			listener = new TcpListener(IPAddress.Loopback, port);
			listener.Start();
			thread = new Thread(Listen) { IsBackground = true };
			thread.Start();
			timer = new Timer(Tick, null, 1000, 1000);
			Say("listening on 127.0.0.1:" + port + " for " + account.Name + " " + symbol.Name, false);
		}

		protected override void OnStop()
		{
			stopping = true;
			if (timer != null) timer.Dispose();
			Core.Instance.TradeAdded -= OnTrade;
			Core.Instance.OrderAdded -= OnOrder;
			Core.Instance.OrdersHistoryAdded -= OnOrderHistory;
			lock (writeLock) { writer = null; if (current != null) current.Close(); }
			if (listener != null) listener.Stop();
			Unsubscribe();
		}

		private void Say(string text, bool error)
		{
			Log("TradingLabs: " + text, error ? StrategyLoggingLevel.Error : StrategyLoggingLevel.Info);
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
						lock (writeLock)
						{
							current = client;
							writer = new StreamWriter(stream, new UTF8Encoding(false)) { NewLine = "\n", AutoFlush = true };
						}
						bool welcomed = false;
						string line;
						while ((line = reader.ReadLine()) != null)
						{
							string[] f = line.Split('|');
							if (!welcomed)
							{
								if (f[0] != "HELLO" || f.Length < 5 || f[1] != token) { Say("refused a connection with a wrong token", true); break; }
								if (f[2] != account.Name || f[3] != symbol.Name)
								{
									Send("ERROR", "this strategy runs " + account.Name + " " + symbol.Name + ", the settings say " + f[2] + " " + f[3]);
									break;
								}
								welcomed = true;
								Hello(int.Parse(f[4], CultureInfo.InvariantCulture));
							}
							else Command(f);
						}
					}
				}
				catch (Exception e) { if (!stopping) Say("connection ended: " + e.Message, true); }
				lock (writeLock) { writer = null; current = null; }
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

		private void Hello(int days)
		{
			lastPing = DateTime.UtcNow;

			// Fills seen since this strategy started, then the orders still resting, so a restarted connector catches up.
			lock (sync)
				foreach (Trade t in fills)
					SendFill(t, true);
			List<string> working = new List<string> { "WORKING" };
			foreach (Order o in Core.Instance.Orders.Where(o => Mine(o.Account, o.Symbol)))
				if (o.Comment != null && o.Comment.StartsWith(Prefix))
				{
					lock (sync) tagById[o.Id] = o.Comment;
					working.Add(o.Comment);
				}
			Send(working.ToArray());

			lock (sync)
			{
				lastBar = lastOpen = DateTime.MinValue;
				history = symbol.GetHistory(Period.MIN1, DateTime.UtcNow.AddDays(-days));
				PushBars();
				history.NewHistoryItem += OnNewBar;
			}
			Send("SYNCED");
		}

		private bool Mine(Account a, Symbol s)
		{
			return a != null && s != null && a.Id == account.Id && s.Id == symbol.Id;
		}

		// ---------------------------------------------------------------- bars
		private void OnNewBar(object sender, HistoryEventArgs e)
		{
			lock (sync) PushBars();
		}

		// Sends every bar not sent yet: the closed ones, then the open of the one still forming.
		private void PushBars()
		{
			if (history == null || history.Count == 0) return;
			List<HistoryItemBar> fresh = new List<HistoryItemBar>();
			for (int i = 1; i < history.Count; i++)           // index 0 is the newest, still forming
			{
				HistoryItemBar bar = (HistoryItemBar)history[i];
				if (bar.TimeLeft <= lastBar) break;
				fresh.Add(bar);
			}
			for (int i = fresh.Count - 1; i >= 0; i--)
			{
				HistoryItemBar b = fresh[i];
				Send("BAR", Ms(b.TimeLeft), Num(b.Open), Num(b.High), Num(b.Low), Num(b.Close));
				lastBar = b.TimeLeft;
			}
			HistoryItemBar forming = (HistoryItemBar)history[0];
			if (forming.TimeLeft > lastOpen)
			{
				lastOpen = forming.TimeLeft;
				Send("OPEN", Ms(forming.TimeLeft), Num(forming.Open));
			}
		}

		private static string Num(double x) { return x.ToString("R", CultureInfo.InvariantCulture); }

		// Quantower keeps times in UTC.
		private static string Ms(DateTime utc)
		{
			return ((long)(utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds).ToString(CultureInfo.InvariantCulture);
		}

		// ---------------------------------------------------------------- orders
		private void Command(string[] f)
		{
			try
			{
				if (f[0] == "PING") { lastPing = DateTime.UtcNow; return; }
				if (f[0] == "FLATAT") { flatAtMs = long.Parse(f[1], CultureInfo.InvariantCulture); flattened = false; return; }
				if (f[0] == "ORDER") Submit(f);
				else if (f[0] == "CANCEL") Cancel(f[1]);
			}
			catch (Exception e)
			{
				Say("command failed: " + e.Message, true);
				if (f.Length > 1) Send("REJECT", f[1], e.Message.Replace('|', ' ').Replace('\n', ' '));
			}
		}

		private void Submit(string[] f)
		{
			// ORDER|name|side|qty|kind|price|oco
			string name = f[1];
			if (!name.StartsWith(Prefix)) { Send("REJECT", name, "not a connector order"); return; }
			double price = f[5] == "" ? 0 : double.Parse(f[5], CultureInfo.InvariantCulture);
			PlaceOrderRequestParameters request = new PlaceOrderRequestParameters
			{
				Account = account,
				Symbol = symbol,
				Side = f[2] == "1" ? Side.Buy : Side.Sell,
				Quantity = int.Parse(f[3], CultureInfo.InvariantCulture),
				OrderTypeId = f[4] == "market" ? OrderType.Market : f[4] == "limit" ? OrderType.Limit : OrderType.Stop,
				TimeInForce = TimeInForce.Day,
				Comment = name,
			};
			if (f[4] == "limit") request.Price = price;
			if (f[4] == "stop") request.TriggerPrice = price;
			if (f[6] != "") lock (sync) groupByTag[name] = f[6];
			TradingOperationResult result = Core.Instance.PlaceOrder(request);
			if (result.Status == TradingOperationResultStatus.Failure)
				Send("REJECT", name, (result.Message ?? "refused").Replace('|', ' ').Replace('\n', ' '));
			else if (result.OrderId != null)
				lock (sync) tagById[result.OrderId] = name;
			Match();                                         // a fill can arrive before the order's number does
		}

		private void Cancel(string tag)
		{
			foreach (Order o in Core.Instance.Orders.Where(o => Mine(o.Account, o.Symbol) && o.Comment == tag).ToList())
				o.Cancel();
		}

		private void OnOrder(Order o)
		{
			if (Mine(o.Account, o.Symbol) && o.Comment != null && o.Comment.StartsWith(Prefix))
				lock (sync) tagById[o.Id] = o.Comment;
		}

		private void OnOrderHistory(OrderHistory o)
		{
			if (Mine(o.Account, o.Symbol) && o.Status == OrderStatus.Refused && o.Comment != null && o.Comment.StartsWith(Prefix))
				Send("REJECT", o.Comment, "refused by the simulator, see Quantower's log");
		}

		private void OnTrade(Trade t)
		{
			if (!Mine(t.Account, t.Symbol)) return;
			lock (sync)
			{
				fills.Add(t);
				unnamed[t] = DateTime.UtcNow;
			}
			Match();
		}

		// Reports each new fill once its order is known. One that stays unknown for 2 seconds was not ours.
		private void Match()
		{
			List<Trade> ready;
			List<string> others = new List<string>();
			lock (sync)
			{
				ready = unnamed.Where(x => tagById.ContainsKey(x.Key.OrderId) || (DateTime.UtcNow - x.Value).TotalSeconds > 2)
					.Select(x => x.Key).OrderBy(t => t.DateTime).ToList();
				foreach (Trade t in ready)
				{
					unnamed.Remove(t);
					string tag, group;
					if (tagById.TryGetValue(t.OrderId, out tag) && groupByTag.TryGetValue(tag, out group))
						others.AddRange(groupByTag.Where(x => x.Value == group && x.Key != tag).Select(x => x.Key));
				}
			}
			foreach (string other in others)               // one cancels the other
				Cancel(other);
			foreach (Trade t in ready)
				SendFill(t, false);
		}

		private void SendFill(Trade t, bool replay)
		{
			// A fill that is not ours (placed by hand) is still reported, so the connector stops trading.
			string tag;
			lock (sync)
				if (!tagById.TryGetValue(t.OrderId, out tag)) tag = "manual-" + t.OrderId;
			Send("FILL", t.Id, tag, Num(t.Price), Num(t.Quantity), Ms(t.DateTime), replay ? "1" : "0");
		}

		// ---------------------------------------------------------------- once a second
		private void Tick(object state)
		{
			try
			{
				Match();
				List<Position> mine = Core.Instance.Positions.Where(p => Mine(p.Account, p.Symbol)).ToList();
				DateTime now = DateTime.UtcNow;
				long nowMs = (long)(now - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
				if (flatAtMs > 0 && !flattened && nowMs >= flatAtMs + 5000 && (now - lastPing).TotalSeconds > 10)
				{
					flattened = true;
					Say("the connector is silent and it is past the flat-by time: closing " + symbol.Name, true);
					foreach (Order o in Core.Instance.Orders.Where(o => Mine(o.Account, o.Symbol) && o.Comment != null && o.Comment.StartsWith(Prefix)).ToList())
						o.Cancel();
					foreach (Position p in mine)
						Core.Instance.ClosePosition(p);
				}
				double held = mine.Sum(p => p.Side == Side.Buy ? p.Quantity : -p.Quantity);
				DateTime dayStart = DayStart(now);
				double pnl = mine.Sum(p => p.GrossPnL.Value);
				lock (sync)
					pnl += fills.Where(t => t.DateTime >= dayStart)
						.Sum(t => (t.GrossPnl == null ? 0 : t.GrossPnl.Value) - (t.Fee == null ? 0 : Math.Abs(t.Fee.Value)));
				Send("ACCOUNT", ((int)Math.Round(held)).ToString(CultureInfo.InvariantCulture), Num(pnl));
			}
			catch (Exception e) { Say("status failed: " + e.Message, true); }
		}

		// The futures trading day starts at 17:00 Chicago.
		private static DateTime DayStart(DateTime utc)
		{
			TimeZoneInfo chicago;
			try { chicago = TimeZoneInfo.FindSystemTimeZoneById("Central Standard Time"); }
			catch (Exception) { chicago = TimeZoneInfo.FindSystemTimeZoneById("America/Chicago"); }
			DateTime local = TimeZoneInfo.ConvertTimeFromUtc(utc, chicago);
			DateTime start = local.Date.AddHours(17);
			if (local < start) start = start.AddDays(-1);
			return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(start, DateTimeKind.Unspecified), chicago);
		}

		private void Unsubscribe()
		{
			lock (sync)
			{
				if (history != null)
				{
					history.NewHistoryItem -= OnNewBar;
					history.Dispose();
					history = null;
				}
			}
		}
	}
}
