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
