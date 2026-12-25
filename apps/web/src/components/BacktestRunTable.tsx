import { LinePlot, ParameterPlot } from "./Plots";
import { EquityCharts } from "./ResultCharts";
import type { BacktestResult } from "@/lib/engine";
import { alphaNote, num, pct, pf } from "@/lib/format";
import { TEMPLATE_NAMES } from "@/lib/runView";

export const LABELS: Record<string, string> = {
  range_bars: "Range bars", direction: "Direction", gap_pct: "Gap threshold", mode: "Mode", fast: "Fast MA",
  slow: "Slow MA", period: "RSI period", lower: "RSI lower", upper: "RSI upper", exit_level: "RSI exit", intraday: "Intraday",
};
export { TEMPLATE_NAMES };

type P = Record<string, string | number | boolean>;

export function stop(p: P) {
  if (p.stop_type === "none") return "None";
  if (p.stop_type === "range") return "Opposite side of range";
  return p.stop_type === "pct" ? `${p.stop_value}%` : `${p.stop_value} points`;
}
export function target(p: P) {
  if (p.target_type === "none") return "None";
  if (p.target_type === "r") return `${p.target_value} x risk`;
  return p.target_type === "pct" ? `${p.target_value}%` : `${p.target_value} points`;
}
export function cell(k: string, p: P) {
  const v = p[k];
  if (k === "gap_pct") return `${v}%`;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

/** Which parameters change across the grid (shown as columns) and which are fixed (shown once). */
export function paramLayout(rows: { params: P }[]) {
  const keys = Object.keys(rows[0]?.params ?? {}).filter((k) => !k.startsWith("stop_") && !k.startsWith("target_"));
  const varies = (f: (p: P) => string) => new Set(rows.map((x) => f(x.params))).size > 1;
  const cols = keys.filter((k) => varies((p) => cell(k, p)));
  const p0 = rows[0]?.params ?? {};
  const hasExits = "stop_type" in p0;
  const stopVaries = hasExits && varies(stop), targetVaries = hasExits && varies(target);
  const fixed = [
    ...keys.filter((k) => !cols.includes(k)).map((k) => `${LABELS[k] ?? k} ${cell(k, p0)}`),
    ...(stopVaries || !hasExits ? [] : [`Stop ${stop(p0)}`]),
    ...(targetVaries || !hasExits ? [] : [`Target ${target(p0)}`]),
  ];
  return { cols, stopVaries, targetVaries, fixed };
}

/** Every combination of a run with its parameters in words and the seven desk metrics. */
export function BacktestRunTable({ r }: { r: BacktestResult }) {
  const keys = Object.keys(r.rows[0]?.params ?? {}).filter((k) => !k.startsWith("stop_") && !k.startsWith("target_"));
  const varies = (f: (p: P) => string) => new Set(r.rows.map((x) => f(x.params))).size > 1;
  const cols = keys.filter((k) => varies((p) => cell(k, p)));
  const fixed = keys.filter((k) => !cols.includes(k));
  const stopVaries = varies(stop), targetVaries = varies(target);
  const p0 = r.rows[0]?.params ?? {};
  const ex = r.execution;
  return (
    <div className="mt-3">
      <ParameterPlot rows={r.rows.map(x => ({ params: x.params, score: x.metrics.sharpe }))} />
      {r.rows.length > 1 && cols.length + Number(stopVaries) + Number(targetVaries) !== 2 && (
        <LinePlot title="Sharpe by combination" labels={r.rows.map((_, i) => `#${i + 1}`)} values={r.rows.map((x) => x.metrics.sharpe)} hint="Numbers match the rows in the table below. Look for a broad level, not one high point." />
      )}
      <EquityCharts trades={r.trades} capital={ex.capital} total={r.rows.length === 1 ? r.rows[0].metrics.total_trades : undefined} />
      <p className="hint mb-2">
        {TEMPLATE_NAMES[r.template] ?? r.template}: {r.combinations} combination{r.combinations === 1 ? "" : "s"}, {r.bars.toLocaleString("en-US")} bars,{r.sessions ? ` ${r.sessions} sessions,` : ""} {r.first_session} to {r.last_session}.
        {" "}Fixed: {[...fixed.map((k) => `${LABELS[k] ?? k} ${cell(k, p0)}`), ...(stopVaries ? [] : [`Stop ${stop(p0)}`]), ...(targetVaries ? [] : [`Target ${target(p0)}`])].join(", ")}.
        {" "}Execution: {ex.contracts} contract(s), point value {ex.point_value}, cost {ex.cost_per_contract} per contract round trip, slippage {ex.slippage_points} points per side, {ex.fee_pct ? `exchange fee ${ex.fee_pct}% per fill, ` : ""}{ex.funding_excluded ? "perpetual funding not charged, " : ""}both hit in one bar: {ex.intrabar.replace("_", " ")}, capital {ex.capital.toLocaleString("en-US")}.
      </p>
      <div className="table-scroll max-h-96 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
        <table className="table">
          <thead>
            <tr>
              <th>#</th>
              {cols.map((k) => <th key={k}>{LABELS[k] ?? k}</th>)}
              {stopVaries && <th>Stop</th>}
              {targetVaries && <th>Target</th>}
              <th className="text-right">Total trades</th>
              <th className="text-right">Win rate</th>
              <th className="text-right">Profit factor</th>
              <th className="text-right">Sharpe</th>
              <th className="text-right" title="The chance the Sharpe is more than the best of this many random tries would show">Deflated Sharpe</th>
              <th className="text-right">Return</th>
              <th className="text-right">Max drawdown</th>
              <th className="text-right">Trades per day</th>
              <th className="text-right" title="Return a year left over after what holding the instrument explains">Alpha a year</th>
              <th className="text-right" title="1 moves like holding the instrument, 0 ignores it">Beta</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x, i) => (
              <tr key={i}>
                <td className="text-mute">{i + 1}</td>
                {cols.map((k) => <td key={k}>{cell(k, x.params)}</td>)}
                {stopVaries && <td>{stop(x.params)}</td>}
                {targetVaries && <td>{target(x.params)}</td>}
                <td className="num">{x.metrics.total_trades}</td>
                <td className="num">{pct(x.metrics.win_rate)}</td>
                <td className="num">{pf(x.metrics.profit_factor, x.metrics.profit_factor_infinite)}</td>
                <td className="num">{num(x.metrics.sharpe)}</td>
                <td className="num">{num(x.metrics.dsr, 3)}</td>
                <td className="num">{pct(x.metrics.return_pct, 2)}</td>
                <td className="num">{pct(x.metrics.max_drawdown_pct, 2)}</td>
                <td className="num">{num(x.metrics.trades_per_day)}</td>
                <td className="num" title={alphaNote(x.market)}>{pct(x.market?.alpha_pct)}{x.market?.alpha_t != null && <span className="text-mute"> (t {num(x.market.alpha_t, 1)})</span>}</td>
                <td className="num">{num(x.market?.beta)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.rows.some((x) => (x.ambiguous_bars ?? 0) > 0) && (
        <p className="hint mt-1">Some trades had stop and target inside one bar; the rule above decided them. Higher resolution data would remove that guess.</p>
      )}
      {r.trades && r.trades.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[14.5px] text-dim">Trades ({r.trades.length})</summary>
          <div className="table-scroll mt-2 max-h-72 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
            <table className="table">
              <thead>
                <tr><th>Entry (UTC)</th><th>Exit (UTC)</th><th>Side</th><th className="text-right">Entry</th><th className="text-right">Exit</th><th>Reason</th><th className="text-right">P&amp;L</th></tr>
              </thead>
              <tbody>
                {r.trades.map((t, i) => (
                  <tr key={i}>
                    <td>{t.entry_ts.slice(0, 16).replace("T", " ")}</td>
                    <td>{t.exit_ts.slice(0, 16).replace("T", " ")}</td>
                    <td>{t.side}</td>
                    <td className="num">{t.entry}</td>
                    <td className="num">{t.exit}</td>
                    <td>{t.reason.replace("_", " ")}</td>
                    <td className={`num ${t.pnl >= 0 ? "text-gain" : "text-loss"}`}>{num(t.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
