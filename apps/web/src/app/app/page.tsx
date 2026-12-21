import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { Kpi, PageHeader } from "@/components/ui";
import { StrategyTable } from "@/components/StrategyTable";
import { Icon } from "@/components/Icon";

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
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  const count = (stage: string) => rows.filter((r) => r.stage === stage).length;
  return (
    <>
      <PageHeader
        section="Trade"
        title="Desk"
        actions={
          <>
            <Link href="/app/demo" className="btn">Try the research demo</Link>
            <Link href="/app/strategies/new" className="btn-primary">
              <Icon name="plus" size={16} />
              Test an idea
            </Link>
          </>
        }
      >
        Every strategy you store and where it stands in the pipeline.
      </PageHeader>

      <div className="mb-8 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Strategies" value={rows.length} accent />
        <Kpi label="Live" value={count("live")} />
        <Kpi label="Paper" value={count("paper")} />
        <Kpi label="Validate or locked OOS" value={count("validate") + count("oos")} />
        <Kpi label="Research or develop" value={count("research") + count("develop") + count("idea")} note={count("idea") ? `${count("idea")} still ideas` : undefined} />
        <Kpi label="Killed" value={count("killed")} />
      </div>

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
