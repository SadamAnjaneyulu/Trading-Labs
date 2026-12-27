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
      <LinePlot title="Profit and loss, after costs" area labels={labels} values={curve} hint={`The running total, trade by trade, on ${capital.toLocaleString("en-US")} of capital. Look for long flat stretches, or profit that comes from a few trades.${partial}`} />
      <LinePlot title="Drawdown" labels={labels} values={drawdown} percent area tone="second" hint={`How far the account was below its best point so far. Deep means a big loss, wide means a slow recovery.${mirrored}`} />
      <EdgeOverTime trades={trades} />
    </div>
  );
}

/** One bar per month, gains up and losses down. */
export function Months({ data }: { data: { month: string; pct: number }[] }) {
  const top = Math.max(...data.map((d) => Math.abs(d.pct)), 1e-9);
  const half = (d: { pct: number }, up: boolean) => ((up ? d.pct > 0 : d.pct < 0) ? `${Math.max(4, (Math.abs(d.pct) / top) * 100)}%` : "0");
  return (
    <figure className="space-y-3 rounded-[9px] border border-line bg-panel p-4" style={{ boxShadow: "var(--shadow-panel)" }}>
      <figcaption className="text-[16px] font-bold tracking-[-0.01em] text-text">Monthly returns (%)</figcaption>
      <div className="flex gap-1 overflow-x-auto pb-1">
        {data.map((d) => (
          <div key={d.month} className="group min-w-12 flex-1 rounded-[6px] px-1 py-1 text-center transition-colors hover:bg-raise/70" title={`${d.month}: ${d.pct.toFixed(2)}%`}>
            <div className="flex h-16 items-end"><div className="w-full rounded-t-[3px] bg-gain/85 transition-opacity group-hover:bg-gain" style={{ height: half(d, true) }} /></div>
            <div className="flex h-16 items-start border-t border-line-strong"><div className="w-full rounded-b-[3px] bg-loss/85 transition-opacity group-hover:bg-loss" style={{ height: half(d, false) }} /></div>
            <div className={`num mt-1.5 text-[12.5px] font-semibold ${d.pct > 0 ? "text-gain" : d.pct < 0 ? "text-loss" : "text-text"}`}>{d.pct.toFixed(1)}</div>
            <div className="num text-[12px] text-mute">{d.month.slice(2)}</div>
          </div>
        ))}
      </div>
    </figure>
  );
}
