import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { MARKETS, STAGES } from "@/lib/constants";
import { Empty, PageHeader } from "@/components/ui";
import { StrategyTable } from "@/components/StrategyTable";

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
  const sortKey = (sp.sort ?? "").replace(/^-/, "") as "sharpe" | "pf" | "ret" | "dd" | "win" | "trades";
  if (["sharpe", "pf", "ret", "dd", "win", "trades"].includes(sortKey)) {
    const dir = sp.sort?.startsWith("-") ? SORTS.desc : SORTS.asc;
    const v = (x: number | null | undefined) => (typeof x === "number" ? x : -Infinity);
    rows = [...rows].sort((a, b) => dir(v(a.backtest[sortKey]), v(b.backtest[sortKey])));
  }
  return (
    <>
      <PageHeader section="Research" title="Strategies">
        Backtest metrics and validation state for every strategy you store.
      </PageHeader>
      <form className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <label className="field">
          Market
          <select name="market" defaultValue={sp.market ?? ""} className="input">
            <option value="">All markets</option>
            {MARKETS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="field">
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
        <label className="field">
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
        <label className="field">
          Search
          <input name="q" defaultValue={sp.q ?? ""} placeholder="Name or instrument" className="input" />
        </label>
        <button className="btn" type="submit">
          Apply
        </button>
        <Link href="/app/strategies/new" className="btn-primary ml-auto">
          New strategy
        </Link>
      </form>
      {rows.length ? (
        <StrategyTable rows={rows} gates={gates} />
      ) : (
        <div className="panel">
          <Empty>{all.length ? "No strategy matches these filters." : "No strategies yet. Add your first one."}</Empty>
        </div>
      )}
      <p className="hint mt-3">Sorting by a metric picks the best looking backtest. That ranking is not evidence of an edge until the strategy clears your gates.</p>
    </>
  );
}
