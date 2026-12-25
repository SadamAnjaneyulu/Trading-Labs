import Link from "next/link";
import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { getGates, listSearchRuns, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { IdeaBox } from "@/components/IdeaBox";
import { RunTable } from "@/components/RunTable";
import { StrategyTable } from "@/components/StrategyTable";
import { LiveLine } from "@/components/ui";

/** The desk in one sentence: what is live, what is on paper, what waits on you. */
function deskLine(all: number, live: number, paper: number, checked: number, waiting: number): string {
  if (!all) return "No strategies yet.";
  const parts = [`${live} live`, `${paper} on paper`, `${checked} being checked`];
  return `${all} strateg${all === 1 ? "y" : "ies"}: ${parts.join(", ")}${waiting ? `; ${waiting} still need rules` : ""}.`;
}

export const metadata = { title: "Desk" };

function Bars({ items }: { items: { label: string; n: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label} className="grid grid-cols-[10.5rem_1fr_2rem] items-center gap-3 text-body">
          <span className="truncate text-dim">{i.label}</span>
          <span className="h-2 rounded-[2px] bg-raise">
            <span className={`block h-2 rounded-[2px] ${i.n ? "bg-accent" : ""}`} style={{ width: `${(i.n / max) * 100}%` }} />
          </span>
          <span className={`num text-right ${i.n ? "font-semibold" : "text-mute"}`}>{i.n}</span>
        </li>
      ))}
    </ul>
  );
}

const LOOK = [
  { href: "/app/markets", title: "Is today trending or range bound?", tab: "Day view" },
  { href: "/app/markets/chain", title: "Is an option dear against the model?", tab: "Option chain" },
  { href: "/app/markets/volatility", title: "Which strikes cost the most?", tab: "Volatility surface" },
  { href: "/app/markets/montecarlo", title: "Where could the price finish?", tab: "Monte Carlo" },
];

const START = [
  { href: "/app/gates", title: "Set your pass marks" },
  { href: "/app/strategies/new", title: "Test your first idea" },
  { href: "/app/lab", title: "Measure trades you already have" },
];

export default async function Overview() {
  const [session, rows, gates, runs] = await Promise.all([auth(), listStrategies(), getGates(), listSearchRuns(1)]);
  const agent = agentReady() && isAdminEmail(session?.user?.email);
  const unwritten = rows.filter((r) => r.stage === "idea" && !r.rules.trim()).slice(0, 5);
  const count = (...stages: string[]) => rows.filter((r) => stages.includes(r.stage)).length;
  const counts: [string, number][] = [
    ["Strategies", rows.length], ["Live", count("live")], ["Paper trading", count("paper")], ["Being checked", count("validate", "oos")],
    ["Ideas and research", count("idea", "research", "develop")], ["Killed", count("killed")],
  ];
  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-page font-semibold tracking-[-.01em]">Desk</h1>
        <LiveLine>{deskLine(rows.length, count("live"), count("paper"), count("validate", "oos"), unwritten.length)}</LiveLine>
      </header>
      <IdeaBox agent={agent} />

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[var(--r-pane)] border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
        {counts.map(([label, n]) => (
          <div key={label} className="flex flex-col-reverse justify-end bg-panel px-4 py-3.5">
            <dt className="text-label text-mute">{label}</dt>
            <dd className={`num text-figure font-medium leading-tight ${n ? "" : "text-mute"}`}>{n}</dd>
          </div>
        ))}
      </dl>

      {unwritten.length > 0 && (
        <section aria-labelledby="needs" className="panel">
          <h2 id="needs" className="panel-title">Needs you</h2>
          <ul className="space-y-3">
            {unwritten.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-medium">{s.name} <span className="font-normal text-mute">has no rules yet</span></span>
                <Link href={`/app/strategies/${s.id}`} className="btn">Write the rules</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {runs.total > 0 && (
        <section aria-labelledby="latest">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="latest" className="text-heading font-semibold">Latest runs</h2>
            <Link href="/app/runs" className="text-body font-medium text-accent hover:underline">All {runs.total} runs</Link>
          </div>
          <RunTable rows={runs.rows.slice(0, 5)} />
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="panel" aria-labelledby="look">
          <h2 id="look" className="panel-title">Markets today</h2>
          <ul className="divide-y divide-line-soft">
            {LOOK.map((l) => (
              <li key={l.href}><Link href={l.href} className="group flex flex-wrap items-baseline justify-between gap-x-4 py-2.5"><span className="font-medium group-hover:text-accent">{l.title}</span><span className="text-label text-mute">{l.tab}</span></Link></li>
            ))}
          </ul>
        </section>
        <section className="panel" aria-labelledby="stand">
          <h2 id="stand" className="panel-title">Where your strategies stand</h2>
          <Bars items={STAGES.map((s) => ({ label: s.name, n: count(s.id) }))} />
        </section>
      </div>

      {rows.length === 0 ? (
        <section aria-labelledby="start" className="panel">
          <h2 id="start" className="panel-title">Set up your desk</h2>
          <ul className="grid gap-6 md:grid-cols-3">
            {START.map((s) => (
              <li key={s.href}>
                <Link href={s.href} className="text-lead font-semibold text-accent hover:underline">{s.title}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section aria-labelledby="recent">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="recent" className="text-heading font-semibold">Strategies changed lately</h2>
            <Link href="/app/strategies" className="text-body font-medium text-accent hover:underline">All strategies</Link>
          </div>
          <StrategyTable rows={rows.slice(0, 8)} gates={gates} />
          <details className="mt-4"><summary className="cursor-pointer text-body text-dim">Count by market</summary><div className="panel mt-3"><Bars items={MARKETS.map((m) => ({ label: m, n: rows.filter((r) => r.market === m).length }))} /></div></details>
        </section>
      )}
    </div>
  );
}
