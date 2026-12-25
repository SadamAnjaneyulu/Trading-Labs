import Link from "next/link";

const REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs";

const PLATFORMS = [
  {
    name: "NinjaTrader 8",
    reaches: "Lucid, Tradeify, MyFundedFutures, FundedNext Futures and other firms that give you a NinjaTrader login.",
    first: "Start on Sim101, its free simulator.",
  },
  {
    name: "TopstepX",
    reaches: "Topstep. Needs Topstep's API subscription.",
    first: "Start on a practice account, and ask Topstep support whether a website Run button is allowed.",
  },
  {
    name: "Quantower",
    reaches: "its own Trading Simulator only. Real and prop firm accounts are refused for now.",
    first: "The simulator needs a paid Quantower licence (Multi-Asset or All-in-One); the free version does not include it.",
  },
  {
    name: "MetaTrader 5",
    reaches: "demo logins only. Firms offer CFDs here, not futures, so prices differ from the futures your test used.",
    first: "Some prop firm accounts also show as demo, so check which login you use. India's central bank lists MetaTrader as unauthorised for forex.",
  },
];

/** Where the futures platforms are connected. A program on the user's computer places the orders, so there is no login form here. */
export function FuturesPlatforms() {
  return (
    <section id="platforms" className="mt-8">
      <h2 className="text-[19px] font-bold">Futures platforms, for prop firm accounts</h2>
      <p className="mt-1 max-w-[72ch] leading-relaxed text-dim">
        Your platform login stays on your own computer. A small program there places the orders, and you press Run and Stop on this site.
        None of these has been tried in the real platform yet, so start on a simulator or demo. Apex and some other firms ban bots, so check yours first.
      </p>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {PLATFORMS.map((p) => (
          <div key={p.name} className="panel">
            <h3 className="text-[17px] font-semibold">{p.name}</h3>
            <p className="mt-1 leading-relaxed text-dim">For {p.reaches}</p>
            <p className="mt-1 leading-relaxed">{p.first}</p>
          </div>
        ))}
      </div>
      <div className="panel mt-4">
        <h3 className="text-[17px] font-semibold">Set it up once, on a Windows computer</h3>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed">
          <li><a className="underline" href={`${REPO}/archive/refs/heads/main.zip`}>Download the program</a> and unzip it. It is in services/connector.</li>
          <li>Follow the <a className="underline" href={`${REPO}/blob/main/docs/CONNECTOR.md`} target="_blank" rel="noreferrer">setup guide</a> for your platform.</li>
          <li>Make a key in <Link className="underline" href="/app/settings">Settings</Link> and give it to the program, so this site can see it.</li>
          <li>Open Live, choose a stored US futures test and press Run.</li>
        </ol>
        <Link className="btn mt-3" href="/app/live">Open Live: Run and Stop</Link>
      </div>
    </section>
  );
}
