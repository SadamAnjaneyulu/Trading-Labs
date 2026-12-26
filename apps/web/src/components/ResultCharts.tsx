import { EdgeOverTime } from "./EdgeOverTime";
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
  // Never ahead of the start: the best point stays the starting capital, so drawdown repeats the profit line.
  const mirrored = Math.max(...curve) <= capital * 0.01 ? " This test never got more than 1% ahead of where it started, so this line has almost the same shape as the one above." : "";
  const partial = total != null && total > trades.length ? ` Only ${trades.length} of ${total} trades were returned, so the curves stop early.` : "";
  return (
    <div className="grid grid-cols-1 gap-7">
      {partial && <p className="text-[14.5px] font-medium text-caution">{partial.trim()}</p>}
      <LinePlot title="Profit and loss, after costs" area labels={labels} values={curve} hint={`The running total, trade by trade, on ${capital.toLocaleString("en-US")} of capital. Look for long flat stretches, or profit that comes from a few trades.${partial}`} />
      <LinePlot title="Drawdown" labels={labels} values={drawdown} percent area tone="second" hint={`How far the account was below its best point so far. Deep means a big loss, wide means a slow recovery.${mirrored}`} />
      <EdgeOverTime trades={trades} />
    </div>
  );
}

/** One bar per month, gains up and losses down. */
export function Months({ data, title = "Monthly returns (%)" }: { data: { month: string; pct: number }[]; title?: string | null }) {
  const top = Math.max(...data.map((d) => Math.abs(d.pct)), 1e-9);
  const half = (d: { pct: number }, up: boolean) => ((up ? d.pct > 0 : d.pct < 0) ? `${(Math.abs(d.pct) / top) * 100}%` : "0");
  return (
    <figure className="space-y-1.5">
      {title ? <figcaption className="text-title font-semibold">{title}</figcaption> : <figcaption className="sr-only">Monthly returns (%)</figcaption>}
      <div className="flex gap-px overflow-x-auto">
        {data.map((d) => (
          <div key={d.month} className="min-w-11 flex-1 text-center" title={`${d.month}: ${d.pct.toFixed(2)}%`}>
            <div className="flex h-14 items-end"><div className="w-full bg-gain" style={{ height: half(d, true) }} /></div>
            <div className="flex h-14 items-start border-t border-line"><div className="w-full bg-loss" style={{ height: half(d, false) }} /></div>
            <div className="num text-caption text-text">{d.pct.toFixed(1)}</div>
            <div className="num text-caption text-mute">{d.month.slice(2)}</div>
          </div>
        ))}
      </div>
    </figure>
  );
}
