import Link from "next/link";
import { getGates, listSearchRuns, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { Kpi, PageHeader } from "@/components/ui";
import { StrategyTable } from "@/components/StrategyTable";
import { Icon } from "@/components/Icon";
import { RowActions } from "@/components/RowActions";

export const metadata = { title: "Desk" };

function Bars({ items }: { items: { label: string; n: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label} className="grid grid-cols-[9.5rem_1fr_2rem] items-center gap-3 text-[13px]">
          <span className="truncate text-dim">{i.label}</span>
          <span className="h-1.5 rounded-full bg-raise">
            <span className={`block h-1.5 rounded-full ${i.n ? "bg-accent" : ""}`} style={{ width: `${(i.n / max) * 100}%` }} />
          </span>
          <span className={`num text-right ${i.n ? "text-text" : "text-mute"}`}>{i.n}</span>
        </li>
      ))}
    </ul>
  );
}

const START = [
  { href: "/app/gates", title: "Set your gates", body: "Choose the pass marks a strategy must clear: deflated Sharpe, overfitting, walk forward and trade concentration." },
  { href: "/app/strategies/new", title: "Test your first idea", body: "Describe what you want to backtest and save the idea to your strategies when you want to keep it." },
  { href: "/app/lab", title: "Measure a trade list", body: "Paste date and P&L lines to get the seven desk metrics and the selection bias checks, then save them to the strategy." },
];

export default async function Overview() {
  const [rows, gates, runs] = await Promise.all([listStrategies(), getGates(), listSearchRuns(1)]);
  const unwritten = rows.filter((r) => r.stage === "idea" && !r.rules.trim()).slice(0, 5);
  const count = (stage: string) => rows.filter((r) => r.stage === stage).length;
  return (
    <>
      <PageHeader
        title="Desk"
        actions={
          <Link href="/app/strategies/new" className="btn-primary">
            <Icon name="plus" size={16} />
            Test an idea
          </Link>
        }
      >
        Every strategy you store and where it stands in the pipeline.
      </PageHeader>

      <div className="mb-8 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Strategies" value={rows.length} accent />
        <Kpi label="Live" value={count("live")} />
        <Kpi label="Paper" value={count("paper")} />
        <Kpi label="Validate or locked" value={count("validate") + count("oos")} />
        <Kpi label="Research or develop" value={count("research") + count("develop") + count("idea")} note={count("idea") ? `${count("idea")} still ideas` : undefined} />
        <Kpi label="Killed" value={count("killed")} />
      </div>

      {unwritten.length > 0 && (
        <section aria-labelledby="needs" className="panel mb-8">
          <h2 id="needs" className="panel-title">Needs you</h2>
          <ul className="space-y-3">
            {unwritten.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  <span className="block font-medium">{s.name}</span>
                  <span className="hint">Still an idea. No rules written yet.</span>
                </span>
                <Link href={`/app/strategies/${s.id}`} className="btn">Write the rules</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {runs.total > 0 && (
        <section aria-labelledby="latest" className="mb-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="latest" className="text-[15px] font-semibold">Latest runs</h2>
            <Link href="/app/runs" className="text-[13px] text-dim hover:text-accent">All runs</Link>
          </div>
          <ul className="panel divide-y divide-line !py-1">
            {runs.rows.slice(0, 5).map((r) => (
              <li key={r.id} className="flex flex-col items-start gap-x-6 gap-y-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <Link href={`/app/runs/${r.id}`} className="font-medium hover:text-accent">{r.title}</Link>
                  {r.rules && <p className="text-[13px] text-dim">{r.rules}</p>}
                  <p className={`text-[13px] ${r.outcome?.bad ? "text-loss" : "text-dim"}`}>{r.outcome?.text ?? "Open the run to read its result."}</p>
                  <p className="num mt-0.5 text-[12.5px] text-mute">{r.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST</p>
                </div>
                <div className="shrink-0"><RowActions kind="run" id={r.id} name={r.title} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {rows.length === 0 ? (
        <section aria-labelledby="start" className="panel">
          <h2 id="start" className="panel-title">
            Set up your desk in three steps
          </h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {START.map((s, i) => (
              <li key={s.href}>
                <Link href={s.href} className="group flex h-full flex-col rounded-[8px] border border-line bg-desk p-4 transition-colors hover:border-line-strong">
                  <span className="num text-[12px] text-accent">Step {i + 1}</span>
                  <span className="mt-1.5 text-[15px] font-semibold group-hover:text-accent">{s.title}</span>
                  <span className="mt-1.5 text-[13.5px] leading-relaxed text-dim">{s.body}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : (
        <>
          <div className="mb-8 grid gap-4 md:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">By stage</h2>
              <Bars items={STAGES.map((s) => ({ label: s.name, n: count(s.id) }))} />
            </section>
            <section className="panel">
              <h2 className="panel-title">By market</h2>
              <Bars items={MARKETS.map((m) => ({ label: m, n: rows.filter((r) => r.market === m).length }))} />
            </section>
          </div>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[15px] font-semibold">Recently updated</h2>
            <Link href="/app/strategies" className="text-[13px] text-dim hover:text-accent">
              All strategies
            </Link>
          </div>
          <StrategyTable rows={rows.slice(0, 8)} gates={gates} />
        </>
      )}
    </>
  );
}
