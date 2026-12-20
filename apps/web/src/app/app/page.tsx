import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { Empty, Kpi, PageHeader } from "@/components/ui";
import { StrategyTable } from "@/components/StrategyTable";

export const metadata = { title: "Status" };

function Bars({ items }: { items: { label: string; n: number }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <ul className="space-y-2">
      {items.map((i) => (
        <li key={i.label} className="grid grid-cols-[9rem_1fr_2rem] items-center gap-3 text-[13px]">
          <span className="text-dim">{i.label}</span>
          <span className="h-2 rounded bg-raise">
            <span className="block h-2 rounded bg-flame" style={{ width: `${(i.n / max) * 100}%` }} />
          </span>
          <span className="num text-right text-mute">{i.n}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function Status() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  const count = (stage: string) => rows.filter((r) => r.stage === stage).length;
  return (
    <>
      <PageHeader section="Desk" title="Status">
        Every strategy you store and where it stands in the pipeline.
      </PageHeader>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Strategies" value={rows.length} accent />
        <Kpi label="Live" value={count("live")} />
        <Kpi label="Paper" value={count("paper")} />
        <Kpi label="Validate or OOS" value={count("validate") + count("oos")} />
        <Kpi label="Research or develop" value={count("research") + count("develop")} />
        <Kpi label="Killed" value={count("killed")} />
      </div>
      {rows.length === 0 ? (
        <div className="panel">
          <Empty>
            No strategies yet. <Link href="/app/strategies/new" className="text-flame underline">Write down your first idea</Link> with
            its hypothesis and what would prove it wrong.
          </Empty>
        </div>
      ) : (
        <>
          <div className="mb-6 grid gap-4 md:grid-cols-2">
            <div className="panel">
              <h2 className="panel-title">By stage</h2>
              <Bars items={STAGES.map((s) => ({ label: s.name, n: count(s.id) }))} />
            </div>
            <div className="panel">
              <h2 className="panel-title">By market</h2>
              <Bars items={MARKETS.map((m) => ({ label: m, n: rows.filter((r) => r.market === m).length }))} />
            </div>
          </div>
          <h2 className="panel-title">Recently updated</h2>
          <StrategyTable rows={rows.slice(0, 8)} gates={gates} />
        </>
      )}
    </>
  );
}
