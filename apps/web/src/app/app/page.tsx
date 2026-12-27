import Link from "next/link";
import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { getGates, listSearchRuns, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { IdeaBox } from "@/components/IdeaBox";
import { RunTable } from "@/components/RunTable";
import { StrategyTable } from "@/components/StrategyTable";

import { Icon } from "@/components/Icon";

export const metadata = { title: "Desk" };

function Bars({ items }: { items: { label: string; n: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  const total = items.reduce((sum, i) => sum + i.n, 0);
  return (
    <ul className="space-y-2.5">
      {items.map((i) => {
        const share = total ? Math.round((i.n / total) * 100) : 0;
        return (
          <li key={i.label} className="grid grid-cols-[10rem_1fr_4.5rem] items-center gap-3 text-[14.5px]">
            <span className={`truncate ${i.n ? "font-medium text-text" : "text-mute"}`}>{i.label}</span>
            <span className="h-2.5 overflow-hidden rounded-full bg-raise">
              <span
                className={`block h-full rounded-full transition-[width] duration-300 ${i.n ? "bg-accent" : ""}`}
                style={{ width: `${i.n ? Math.max(3, (i.n / max) * 100) : 0}%` }}
              />
            </span>
            <span className={`num text-right ${i.n ? "font-semibold text-text" : "text-mute"}`}>
              {i.n} <span className="text-[12.5px] font-normal text-mute">{total ? `${share}%` : ""}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const LOOK = [
  { href: "/app/markets", title: "Is today trending or range bound?", tab: "Day view", desc: "Intraday profile and key levels" },
  { href: "/app/markets/chain", title: "Is an option dear against the model?", tab: "Option chain", desc: "Live Greeks and mispricing check" },
  { href: "/app/markets/volatility", title: "Which strikes cost the most?", tab: "Volatility surface", desc: "Smile, skew and 3D term sheet" },
  { href: "/app/markets/montecarlo", title: "Where could the price finish?", tab: "Monte Carlo", desc: "Simulated terminal paths" },
];

const START = [
  { href: "/app/gates", title: "Set your pass marks", body: "Choose what a strategy must clear: deflated Sharpe, overfitting, walk forward and trade concentration." },
  { href: "/app/strategies/new", title: "Test your first idea", body: "Describe it above, then save the ones worth keeping as strategies." },
  { href: "/app/lab", title: "Measure trades you already have", body: "Paste date and profit lines to get every metric and the luck checks." },
];

export default async function Overview() {
  const [session, rows, gates, runs] = await Promise.all([auth(), listStrategies(), getGates(), listSearchRuns(1)]);
  const agent = agentReady() && isAdminEmail(session?.user?.email);
  const unwritten = rows.filter((r) => r.stage === "idea" && !r.rules.trim()).slice(0, 5);
  const count = (...stages: string[]) => rows.filter((r) => stages.includes(r.stage)).length;
  const counts: { label: string; n: number; href: string; tone?: string }[] = [
    { label: "Strategies", n: rows.length, href: "/app/strategies" },
    { label: "Live", n: count("live"), href: "/app/live", tone: count("live") ? "text-gain" : undefined },
    { label: "Paper trading", n: count("paper"), href: "/app/paper", tone: count("paper") ? "text-accent" : undefined },
    { label: "Being checked", n: count("validate", "oos"), href: "/app/pipeline" },
    { label: "Ideas & research", n: count("idea", "research", "develop"), href: "/app/pipeline" },
    { label: "Killed", n: count("killed"), href: "/app/strategies?stage=killed", tone: count("killed") ? "text-mute" : undefined },
  ];
  return (
    <div className="space-y-7">
      <h1 className="sr-only">Desk</h1>
      <IdeaBox agent={agent} />

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {counts.map((c) => (
          <Link
            key={c.label}
            href={c.href}
            className="group flex flex-col-reverse justify-end rounded-[10px] border border-line bg-panel px-4 py-3.5 transition-[border-color,background-color,transform] duration-150 hover:border-line-strong hover:bg-raise/40 active:scale-[0.99]"
            style={{ boxShadow: "var(--shadow-panel)" }}
          >
            <dt className="flex items-center justify-between gap-1 text-[13.5px] font-medium text-dim group-hover:text-text">
              <span>{c.label}</span>
              <Icon name="arrowRight" size={13} className="text-mute opacity-0 transition-opacity group-hover:opacity-100" />
            </dt>
            <dd className={`num text-[28px] font-bold leading-tight tracking-[-0.02em] ${c.tone ?? "text-text"}`}>{c.n}</dd>
          </Link>
        ))}
      </dl>

      {unwritten.length > 0 && (
        <section aria-labelledby="needs" className="panel border-l-[4px] border-l-caution">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="needs" className="text-[17.5px] font-semibold tracking-[-0.01em]">Needs you</h2>
            <span className="chip">{unwritten.length} pending</span>
          </div>
          <ul className="divide-y divide-line-soft">
            {unwritten.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <span>
                  <span className="block font-semibold text-text">{s.name}</span>
                  <span className="hint">Still an idea. No rules written yet.</span>
                </span>
                <Link href={`/app/strategies/${s.id}`} className="btn btn-sm">
                  Write the rules
                  <Icon name="arrowRight" size={13} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {runs.total > 0 && (
        <section aria-labelledby="latest">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="latest" className="text-[18.5px] font-semibold tracking-[-0.01em]">Latest runs</h2>
            <Link href="/app/runs" className="inline-flex items-center gap-1 text-[14.5px] font-semibold text-accent hover:underline">
              All {runs.total} runs
              <Icon name="arrowRight" size={14} />
            </Link>
          </div>
          <RunTable rows={runs.rows.slice(0, 5)} />
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="panel" aria-labelledby="look">
          <div className="mb-4 flex items-center justify-between">
            <h2 id="look" className="text-[17.5px] font-semibold tracking-[-0.01em]">Markets today</h2>
            <Link href="/app/markets" className="text-[13.5px] font-semibold text-accent hover:underline">Open terminal</Link>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {LOOK.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="group flex h-full flex-col justify-between gap-2 rounded-[8px] border border-line bg-desk/50 p-3.5 transition-colors hover:border-accent/50 hover:bg-accent-soft/40"
                >
                  <div>
                    <span className="chip mb-2 !bg-panel !text-[12px]">{l.tab}</span>
                    <span className="block text-[14.5px] font-semibold leading-snug text-text group-hover:text-accent">{l.title}</span>
                  </div>
                  <span className="flex items-center justify-between text-[13px] text-mute">
                    <span>{l.desc}</span>
                    <Icon name="arrowRight" size={13} className="flex-none transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel" aria-labelledby="stand">
          <div className="mb-4 flex items-center justify-between">
            <h2 id="stand" className="text-[17.5px] font-semibold tracking-[-0.01em]">Where your strategies stand</h2>
            <Link href="/app/pipeline" className="text-[13.5px] font-semibold text-accent hover:underline">Pipeline</Link>
          </div>
          <Bars items={STAGES.map((s) => ({ label: s.name, n: count(s.id) }))} />
        </section>
      </div>

      {rows.length === 0 ? (
        <section aria-labelledby="start" className="panel">
          <h2 id="start" className="panel-title">Set up your desk</h2>
          <ul className="grid gap-4 md:grid-cols-3">
            {START.map((s, i) => (
              <li key={s.href}>
                <Link href={s.href} className="group block h-full rounded-[8px] border border-line bg-desk/50 p-4 transition-colors hover:border-accent/50 hover:bg-accent-soft/30">
                  <span className="num text-[12.5px] font-semibold text-accent">0{i + 1}</span>
                  <span className="mt-1 block text-[15.5px] font-semibold text-text group-hover:text-accent">{s.title}</span>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-dim">{s.body}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section aria-labelledby="recent">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="recent" className="text-[18.5px] font-semibold tracking-[-0.01em]">Strategies changed lately</h2>
            <Link href="/app/strategies" className="inline-flex items-center gap-1 text-[14.5px] font-semibold text-accent hover:underline">
              All strategies
              <Icon name="arrowRight" size={14} />
            </Link>
          </div>
          <StrategyTable rows={rows.slice(0, 8)} gates={gates} />
          <details className="mt-4 rounded-[9px] border border-line bg-panel px-4 py-3">
            <summary className="cursor-pointer text-[14.5px] font-medium text-dim hover:text-text">Count by market</summary>
            <div className="pt-4"><Bars items={MARKETS.map((m) => ({ label: m, n: rows.filter((r) => r.market === m).length }))} /></div>
          </details>
        </section>
      )}
    </div>
  );
}
