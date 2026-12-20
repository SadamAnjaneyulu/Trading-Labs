import type { CodeRunResult } from "@/lib/agentTools";
import { num, pct, pf } from "@/lib/format";

/** Result of AI written strategy code: the seven desk metrics, the settings used and the code itself. */
export function CodeRunCard({ r }: { r: CodeRunResult }) {
  const m = r.metrics;
  const ex = r.execution;
  return (
    <div className="mt-3">
      <p className="text-[12px] font-semibold text-caution">AI written code. Read it before you trust the numbers.</p>
      <p className="hint mb-2">
        {r.market}/{r.symbol} {r.timeframe}, {r.bars.toLocaleString("en-US")} bars, {r.first.slice(0, 10)} to {r.last.slice(0, 10)}. Execution: {ex.contracts} contract(s), point value {ex.point_value}, cost {ex.cost_per_contract} per contract round trip, slippage {ex.slippage_points} points per side, both hit in one bar: {ex.intrabar.replace("_", " ")}, capital {ex.capital.toLocaleString("en-US")}.
      </p>
      {m ? (
        <div className="overflow-x-auto rounded-xl border border-line bg-panel">
          <table className="table">
            <thead>
              <tr>
                <th className="text-right">Total trades</th><th className="text-right">Win rate</th><th className="text-right">Profit factor</th>
                <th className="text-right">Sharpe</th><th className="text-right">Return</th><th className="text-right">Max drawdown</th><th className="text-right">Trades per day</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="num">{m.total_trades}</td>
                <td className="num">{pct(m.win_rate)}</td>
                <td className="num">{pf(m.profit_factor, m.profit_factor_infinite)}</td>
                <td className="num">{num(m.sharpe)}</td>
                <td className="num">{pct(m.return_pct, 2)}</td>
                <td className="num">{pct(m.max_drawdown_pct, 2)}</td>
                <td className="num">{num(m.trades_per_day)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <p className="hint">The code produced no trades.</p>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer text-[13px] text-dim">Show the code</summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-raise p-3 text-[12px]">{r.code}</pre>
      </details>
    </div>
  );
}
