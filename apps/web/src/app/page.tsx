import Link from "next/link";
import { auth } from "@/auth";

const stages = ["Idea", "Research", "Develop", "Validate", "Locked OOS", "Paper", "Live"];

const tools = [
  {
    name: "Strategy registry",
    body: "Every idea with its hypothesis, mechanism, exact rules and the result that would kill it. Seven desk metrics on one line: trades, win rate, profit factor, Sharpe, return, max drawdown, trades per day.",
  },
  {
    name: "Selection bias checks",
    body: "Deflated Sharpe from the real number of combinations you searched, Probability of Backtest Overfitting by CSCV, and White's Reality Check on the whole search.",
  },
  {
    name: "Funded lab",
    body: "Run your trade lists through a prop evaluation you define. Pass rate, failures by drawdown and daily limit, cost per funded account and trading days to the next one.",
  },
  {
    name: "Research ledger",
    body: "Each change, the reason for it, the data it touched and how many combinations it added. The more you reuse the same data, the more the ledger shows it.",
  },
];

export default async function Landing() {
  const session = await auth();
  const cta = session ? { href: "/app", label: "Open your lab" } : { href: "/login", label: "Sign in" };
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <header className="flex items-center justify-between">
        <span className="text-xl font-bold text-flame">Trading Labs</span>
        <Link href={cta.href} className="btn-primary">
          {cta.label}
        </Link>
      </header>

      <section className="mt-24 max-w-3xl">
        <h1 className="text-5xl font-semibold leading-[1.05] tracking-tight md:text-6xl">
          Find out if the edge is real before a prop firm does.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-dim">
          A research desk for systematic traders across Indian options and equity, US futures and equity, crypto and
          commodities. Search as widely as you like; the lab keeps count of every combination and makes each strategy
          earn its way to the next stage.
        </p>
        <div className="mt-8 flex gap-3">
          <Link href={cta.href} className="btn-primary px-6 py-3 text-base">
            {cta.label}
          </Link>
        </div>
      </section>

      <section aria-label="Pipeline" className="mt-20 overflow-x-auto">
        <ol className="flex min-w-max items-stretch gap-0">
          {stages.map((s, i) => (
            <li key={s} className="flex items-center">
              <span
                className={`rounded-lg border px-4 py-3 text-sm ${i === stages.length - 1 ? "border-flame text-flame" : "border-line text-dim"}`}
              >
                {s}
              </span>
              {i < stages.length - 1 && <span className="mx-2 h-px w-6 bg-line" aria-hidden />}
            </li>
          ))}
        </ol>
        <p className="hint mt-3">Most ideas should stop before Live. That is the lab working.</p>
      </section>

      <section className="mt-20 grid gap-x-12 gap-y-10 md:grid-cols-2">
        {tools.map((t) => (
          <div key={t.name} className="border-t border-line pt-5">
            <h2 className="text-lg font-semibold">{t.name}</h2>
            <p className="mt-2 leading-relaxed text-dim">{t.body}</p>
          </div>
        ))}
      </section>

      <footer className="hint mt-24 border-t border-line pt-6">
        Research tooling only. Nothing here is investment advice, and past performance does not predict future results.
      </footer>
    </main>
  );
}
