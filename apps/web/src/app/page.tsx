import Link from "next/link";
import { auth } from "@/auth";
import { Mark } from "@/components/Brand";

/**
 * The illustration in the hero. It shows how a disciplined pipeline narrows: most ideas stop early,
 * and each stop has a named reason. These are example figures, labelled as such on the page.
 */
const FUNNEL = [
  { stage: "Idea", n: 48, stop: "17 never reached a test: no mechanism behind them" },
  { stage: "Research", n: 31, stop: "17 stopped here: no edge after costs on development data" },
  { stage: "Develop", n: 14, stop: "8 stopped here: isolated parameter peaks, no stable region" },
  { stage: "Validate", n: 6, stop: "3 stopped here: deflated Sharpe or Reality Check below the bar" },
  { stage: "Locked out of sample", n: 3, stop: "1 stopped on the one look at untouched data" },
  { stage: "Paper", n: 2, stop: "1 stopped: forward Sharpe under a third of the backtest" },
  { stage: "Live", n: 1, stop: "Sized on a funded account" },
];

const CHECKS = [
  {
    title: "Selection bias",
    body: "Your best backtest was chosen from a search. The lab deflates its Sharpe by the true number of combinations you tried and runs White's Reality Check on the whole search, so a lucky winner is named as one.",
    terms: ["Deflated Sharpe ratio", "Reality Check", "Probabilistic Sharpe"],
  },
  {
    title: "Overfitting",
    body: "Combinatorially symmetric cross validation measures how often the in sample winner falls to the bottom half out of sample. Walk forward efficiency shows how much of the edge survives on data the rules never saw.",
    terms: ["Probability of backtest overfitting", "Walk forward efficiency"],
  },
  {
    title: "Fragility",
    body: "An edge that lives in five trades, or vanishes after two more ticks of slippage, is not the same edge as one that holds. The lab measures trade concentration and reruns your list under extra cost.",
    terms: ["Top trade share", "Cost and slippage stress", "Losing runs"],
  },
];

const STEPS = [
  ["Idea and research", "Write the hypothesis and the result that would kill it, then search widely on development data and log every grid."],
  ["Develop", "Diagnose failures by cause: entry, exit, costs or regime. Change rules only for a structural reason, then freeze them."],
  ["Validate and lock", "Run the overfitting tests on the frozen rules, then look once at untouched data. Any change after that marks it contaminated."],
  ["Live", "Record forward results with no edits after the fact. Compare forward Sharpe with the backtest before you size up."],
];

const TOOLS = [
  { name: "Strategy registry", body: "Each strategy with its hypothesis, mechanism, exact rules and falsification test, and the same seven desk metrics on every row." },
  { name: "Research ledger", body: "Every change, the reason for it, the data it touched and the combinations it added. Reusing the same data shows up in the count." },
  { name: "Import trades", body: "Paste a trade list and get the desk metrics, selection bias checks and fragility checks in one pass, then save them to a strategy." },
  { name: "Gates", body: "Set your own pass marks. A strategy reads as passing only when every gate you set has evidence that clears it. Missing evidence is never a pass." },
  { name: "Prop sim", body: "Run your trade lists through the prop firm rules you enter: pass rate, failures by drawdown and daily limit, cost per funded account and expected payouts." },
  { name: "Agent", body: "Describe a test in plain words. The agent reads your market data, runs the backtest grid on the engine and returns every combination's metrics." },
];

const PRINCIPLES = [
  { title: "Your research stays yours", body: "Strategies, ledgers and results are scoped to your account. Export everything as one JSON file whenever you want." },
  { title: "Methods you can check", body: "Every metric has a written definition and a published source. No black box scores and no composite ratings." },
  { title: "No signals, no promises", body: "Trading Labs is research tooling. It tells you when a result could be luck. It never tells you what to trade." },
];

const MARKETS = ["Indian index and stock options", "Indian equity", "US futures", "US equity", "Crypto", "Commodities"];

const H2 = "text-[30px] font-semibold leading-tight md:text-[36px]";

export default async function Landing() {
  const session = await auth();
  const signedIn = !!session?.user;
  const primary = signedIn ? { href: "/app", label: "Open your lab" } : { href: "/login", label: "Start your lab" };
  const max = FUNNEL[0].n;

  return (
    <div className="relative overflow-hidden">
      {/* a faint ruled grid behind the hero, like graph paper on a desk */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[720px] opacity-40"
        style={{
          backgroundImage: "linear-gradient(var(--color-line-soft) 1px, transparent 1px), linear-gradient(90deg, var(--color-line-soft) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          maskImage: "linear-gradient(to bottom, black, transparent)",
          WebkitMaskImage: "linear-gradient(to bottom, black, transparent)",
        }}
      />

      <header className="relative mx-auto flex max-w-[1180px] items-center justify-between px-5 py-5 md:px-8">
        <Link href="/" className="inline-flex items-center gap-2.5 text-[16px] font-semibold">
          <Mark />
          Trading Labs
        </Link>
        <nav aria-label="Site" className="flex items-center gap-1 sm:gap-2">
          <a href="#checks" className="btn-ghost hidden sm:inline-flex">
            Method
          </a>
          <a href="#tools" className="btn-ghost hidden sm:inline-flex">
            Workspace
          </a>
          {!signedIn && (
            <Link href="/login" className="btn-ghost">
              Sign in
            </Link>
          )}
          <Link href={primary.href} className="btn-primary">
            {primary.label}
          </Link>
        </nav>
      </header>

      <main className="relative">
        <section className="mx-auto grid max-w-[1180px] gap-12 px-5 pb-20 pt-14 md:px-8 md:pt-20 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
          <div className="max-w-[36rem]">
            <h1 className="text-[40px] font-semibold leading-[1.06] sm:text-[52px]">
              Know if the edge is real before you put capital behind it.
            </h1>
            <p className="mt-6 text-[17px] leading-relaxed text-dim">
              Trading Labs is a research desk for systematic traders. Search as widely as you like. The lab counts every
              combination you test, checks your best result against what luck alone would produce, and makes each strategy
              earn its way to the next stage.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={primary.href} className="btn-primary h-11 px-6 text-[15px]">
                {primary.label}
              </Link>
              <a href="#checks" className="btn h-11 px-5 text-[15px]">
                See what it checks
              </a>
            </div>
            <p className="hint mt-5">Your strategies, ledgers and results are private to your account.</p>
          </div>

          <figure
            className="self-start rounded-[12px] border border-line-strong/80 bg-panel p-6 md:p-7"
            style={{ boxShadow: "var(--shadow-pop)" }}
          >
            <figcaption className="mb-5 flex items-baseline justify-between gap-4 border-b border-line pb-3.5">
              <span className="text-[15.5px] font-bold tracking-[-0.01em]">How a year of ideas narrows</span>
              <span className="chip !py-px !text-[12px]">Example figures</span>
            </figcaption>
            <ol className="flex flex-col gap-3.5">
              {FUNNEL.map((f, i) => {
                const last = i === FUNNEL.length - 1;
                return (
                  <li key={f.stage} className="grid grid-cols-[7.5rem_1fr_2rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[9rem_1fr_2rem]">
                    <span className={`text-[14px] ${last ? "font-bold text-accent" : "font-medium text-dim"}`}>{f.stage}</span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-raise">
                      <span
                        className={`block h-full rounded-full ${last ? "bg-accent" : "bg-line-strong"}`}
                        style={{ width: `${Math.max(5, (f.n / max) * 100)}%` }}
                      />
                    </span>
                    <span className={`num text-right text-[14.5px] ${last ? "font-bold text-accent" : "font-semibold text-text"}`}>{f.n}</span>
                    <span className="col-span-3 text-[13.5px] leading-snug text-mute sm:col-span-2 sm:col-start-2">{f.stop}</span>
                  </li>
                );
              })}
            </ol>
            <p className="note mt-5 text-[14px]">
              Most ideas should stop before Live. Each stop has a recorded reason, so the next search starts from what failed.
            </p>
          </figure>
        </section>

        <section className="border-y border-line bg-desk">
          <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-8 gap-y-3 px-5 py-6 md:px-8">
            <span className="text-[14.5px] text-mute">Built for</span>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-[15px] text-dim">
              {MARKETS.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        </section>

        <section id="checks" className="mx-auto max-w-[1180px] scroll-mt-8 px-5 py-20 md:px-8 md:py-24">
          <div className="max-w-[44rem]">
            <h2 className={H2}>A backtest is the winner of a search. The lab keeps count of the search.</h2>
            <p className="mt-4 text-[16px] leading-relaxed text-dim">
              Test enough combinations and one will look excellent by chance. Three families of checks separate an edge you can
              trade from one the search produced.
            </p>
          </div>
          <div className="mt-12 grid gap-px overflow-hidden rounded-[6px] border border-line bg-line md:grid-cols-3">
            {CHECKS.map((c) => (
              <article key={c.title} className="flex flex-col bg-panel p-6">
                <h3 className="text-[17px] font-semibold">{c.title}</h3>
                <p className="mt-3 flex-1 text-[15.5px] leading-relaxed text-dim">{c.body}</p>
                <ul className="mt-5 flex flex-wrap gap-1.5">
                  {c.terms.map((t) => (
                    <li key={t} className="chip">
                      {t}
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section className="border-t border-line bg-desk">
          <div className="mx-auto max-w-[1180px] px-5 py-20 md:px-8 md:py-24">
            <h2 className={`max-w-[40rem] ${H2}`}>Seven stages, one rule: a strategy moves forward only on evidence.</h2>
            <ol className="mt-12 grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map(([t, b], i) => (
                <li key={t} className="border-t border-line-strong pt-5">
                  <span className="num text-[14.5px] text-accent">Step {i + 1}</span>
                  <h3 className="mt-2 text-[16px] font-semibold">{t}</h3>
                  <p className="mt-2 text-[15.5px] leading-relaxed text-dim">{b}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="tools" className="mx-auto max-w-[1180px] scroll-mt-8 px-5 py-20 md:px-8 md:py-24">
          <h2 className={`max-w-[40rem] ${H2}`}>One workspace from first idea to funded account.</h2>
          <dl className="mt-12 grid gap-x-12 md:grid-cols-2">
            {TOOLS.map((t) => (
              <div key={t.name} className="grid gap-2 border-t border-line py-6 sm:grid-cols-[11rem_1fr] sm:gap-6">
                <dt className="text-[15px] font-semibold">{t.name}</dt>
                <dd className="text-[15.5px] leading-relaxed text-dim">{t.body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="border-t border-line bg-desk">
          <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-20 md:grid-cols-3 md:px-8">
            {PRINCIPLES.map((p) => (
              <div key={p.title}>
                <h3 className="text-[16px] font-semibold">{p.title}</h3>
                <p className="mt-2 text-[15.5px] leading-relaxed text-dim">{p.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-[1180px] px-5 py-20 md:px-8 md:py-24">
          <div className="flex flex-col items-start justify-between gap-8 rounded-[6px] border border-line bg-panel p-8 md:flex-row md:items-center md:p-10">
            <div className="max-w-[36rem]">
              <h2 className="text-[26px] font-semibold leading-tight">Put your next idea through the desk.</h2>
              <p className="mt-3 text-[15px] leading-relaxed text-dim">
                Write the hypothesis, paste a trade list and see whether the result clears what noise alone would give you.
              </p>
            </div>
            <Link href={primary.href} className="btn-primary h-11 flex-none px-6 text-[15px]">
              {primary.label}
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1180px] flex-col gap-4 px-5 py-8 text-[14.5px] text-mute md:flex-row md:items-center md:justify-between md:px-8">
          <span className="inline-flex items-center gap-2 text-dim">
            <Mark size={18} />
            Trading Labs
          </span>
          <p className="max-w-[60ch] leading-relaxed">
            Research tooling only. Nothing here is investment advice, and past performance does not predict future results.
          </p>
        </div>
      </footer>
    </div>
  );
}
