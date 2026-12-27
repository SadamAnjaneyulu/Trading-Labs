import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { Empty, PageHeader } from "@/components/ui";
import { StrategyTable } from "@/components/StrategyTable";
import { Icon } from "@/components/Icon";

export const metadata = { title: "Strategies" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const SORTS: Record<string, (a: number, b: number) => number> = { asc: (a, b) => a - b, desc: (a, b) => b - a };

export default async function Strategies({ searchParams }: { searchParams: SP }) {
  const raw = await searchParams;
  const sp = { market: one(raw.market), stage: one(raw.stage), q: one(raw.q), sort: one(raw.sort) };
  const [all, gates] = await Promise.all([listStrategies(), getGates()]);
  const q = (sp.q ?? "").toLowerCase();
  let rows = all.filter(
    (s) =>
      (!sp.market || s.market === sp.market) &&
      (!sp.stage || s.stage === sp.stage) &&
      (!q || `${s.name} ${s.instrument}`.toLowerCase().includes(q)),
  );
  const filtered = !!(sp.market || sp.stage || sp.q || sp.sort);
  const sortKey = (sp.sort ?? "").replace(/^-/, "") as "sharpe" | "pf" | "ret" | "dd" | "win" | "trades";
  if (["sharpe", "pf", "ret", "dd", "win", "trades"].includes(sortKey)) {
    const dir = sp.sort?.startsWith("-") ? SORTS.desc : SORTS.asc;
    const v = (x: number | null | undefined) => (typeof x === "number" ? x : -Infinity);
    rows = [...rows].sort((a, b) => dir(v(a.backtest[sortKey]), v(b.backtest[sortKey])));
  }
  return (
    <>
      <PageHeader
        title="Strategies"
        actions={
          <Link href="/app/strategies/new" className="btn-primary">
            <Icon name="plus" size={16} />
            Test an idea
          </Link>
        }
      >
        Backtest metrics and gate status for every strategy you store.
      </PageHeader>
      <form className="panel mb-5 flex flex-wrap items-end gap-3 !p-4" role="search" aria-label="Filter strategies">
        <label className="field min-w-[9.5rem]">
          Market
          <select name="market" defaultValue={sp.market ?? ""} className="input">
            <option value="">All markets</option>
            {MARKETS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="field min-w-[9.5rem]">
          Stage
          <select name="stage" defaultValue={sp.stage ?? ""} className="input">
            <option value="">All stages</option>
            {STAGES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field min-w-[11rem]">
          Sort by
          <select name="sort" defaultValue={sp.sort ?? ""} className="input">
            <option value="">Last updated</option>
            <option value="-sharpe">Sharpe, high to low</option>
            <option value="-pf">Profit factor, high to low</option>
            <option value="-ret">Return, high to low</option>
            <option value="dd">Max drawdown, low to high</option>
            <option value="-win">Win rate, high to low</option>
            <option value="-trades">Trades, most first</option>
          </select>
        </label>
        <label className="field min-w-[11rem] grow">
          Search
          <input name="q" defaultValue={sp.q ?? ""} placeholder="Name or instrument" className="input" />
        </label>
        <div className="flex items-center gap-2">
          <button className="btn-primary" type="submit">
            Apply filters
          </button>
          {filtered && (
            <Link href="/app/strategies" className="btn-ghost">
              Clear
            </Link>
          )}
        </div>
        <span className="chip ml-auto self-center">
          {rows.length} of {all.length} {all.length === 1 ? "strategy" : "strategies"}
        </span>
      </form>
      {rows.length ? (
        <StrategyTable rows={rows} gates={gates} />
      ) : (
        <div className="panel">
          {all.length ? (
            <Empty title="No strategy matches these filters" action={<Link href="/app/strategies" className="btn">Clear filters</Link>}>
              Try another market or stage, or search for part of the name.
            </Empty>
          ) : (
            <Empty title="No strategies yet" action={<Link href="/app/strategies/new" className="btn-primary">Test an idea</Link>}>
              Start with the agent or record your hypothesis and trading rules manually.
            </Empty>
          )}
        </div>
      )}
      <p className="hint mt-3">Sorting by a metric ranks the best looking backtests. A high rank is not evidence of an edge until the strategy clears your gates.</p>
    </>
  );
}
