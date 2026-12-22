import { LinePlot } from "./Plots";

type Trade = { exit_ts: string; pnl: number };

/** Equity and drawdown from the trades a test returned. Nothing is drawn that the test did not produce. */
export function EquityCharts({ trades, capital, total }: { trades?: Trade[] | null; capital: number; total?: number }) {
  if (!trades?.length || !(capital > 0)) return null;
  let equity = capital, peak = capital;
  const curve: number[] = [], drawdown: number[] = [];
  for (const t of trades) {
    equity += t.pnl;
    peak = Math.max(peak, equity);
    curve.push(equity - capital);
    drawdown.push(equity / peak - 1);
  }
  const labels = trades.map((t) => t.exit_ts.slice(0, 10));
  const partial = total != null && total > trades.length ? ` Only ${trades.length} of ${total} trades were returned, so the curves stop early.` : "";
  return (
    <div className="my-3 grid gap-4">
      <LinePlot title="Profit and loss, after costs" labels={labels} values={curve} hint={`Running total trade by trade on ${capital.toLocaleString("en-US")} capital.${partial}`} />
      <LinePlot title="Drawdown" labels={labels} values={drawdown} percent />
    </div>
  );
}

/** One bar per month, gains up and losses down. */
export function Months({ data }: { data: { month: string; pct: number }[] }) {
  const top = Math.max(...data.map((d) => Math.abs(d.pct)), 1e-9);
  const half = (d: { pct: number }, up: boolean) => ((up ? d.pct > 0 : d.pct < 0) ? `${(Math.abs(d.pct) / top) * 100}%` : "0");
  return (
    <figure className="space-y-1.5">
      <figcaption className="font-medium">Monthly returns (%)</figcaption>
      <div className="flex gap-px overflow-x-auto">
        {data.map((d) => (
          <div key={d.month} className="min-w-9 flex-1 text-center" title={`${d.month}: ${d.pct.toFixed(2)}%`}>
            <div className="flex h-14 items-end"><div className="w-full bg-gain" style={{ height: half(d, true) }} /></div>
            <div className="flex h-14 items-start border-t border-line"><div className="w-full bg-loss" style={{ height: half(d, false) }} /></div>
            <div className="num text-[11px] text-text">{d.pct.toFixed(1)}</div>
            <div className="num text-[10px] text-mute">{d.month.slice(2)}</div>
          </div>
        ))}
      </div>
    </figure>
  );
}
