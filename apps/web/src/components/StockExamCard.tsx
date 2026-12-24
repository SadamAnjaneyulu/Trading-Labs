import { CHECK_STYLE, checkText, STATUS_NAMES } from "@/lib/checks";
import type { StockExamResult } from "@/lib/engine";
import { alphaNote, niceDay, num, pct, pf } from "@/lib/format";
import { stockVerdict } from "@/lib/runView";
import { SURVIVORS_NOTE } from "@/lib/research/universeTypes";
import { Metrics, Note, Verdict } from "./ui";

/** The result of a stock exam: the pass mark, the group's metrics, then every stock in name order. */
export function StockExamCard({ r }: { r: StockExamResult & { different?: string[] } }) {
  const m = r.metrics, fit = r.market, line = stockVerdict(r);
  return (
    <div className="space-y-6">
      <Verdict bad={line.bad}>{line.text}</Verdict>
      <section>
        <h2 className="mb-1 text-[18px] font-semibold">The pass mark</h2>
        <ul className="num text-[15px]">
          {r.checks.map((c) => <li key={c.name}>{checkText(c)}, <span className={`font-medium ${c.status === "no_limit" ? "" : CHECK_STYLE[c.status]}`}>{STATUS_NAMES[c.status]}</span></li>)}
        </ul>
        <p className="mt-1 text-[14.5px] text-dim">
          {r.sessions} trading days, {niceDay(r.first)} to {niceDay(r.last)}. Nobody had opened these {r.rows.length} stocks. They were drawn at random before the exam ran.
          {r.different?.length ? ` You said this is a different kind of rule from: ${r.different.join("; ")}.` : ""}
        </p>
        {r.note && <p className="hint">{r.note}</p>}
      </section>
      <section>
        <h2 className="mb-2 text-[18px] font-semibold">The {r.rows.length} stocks as one group</h2>
        <Metrics items={[
          { label: "Sharpe", value: num(m.sharpe) },
          { label: "Profit factor", value: pf(m.profit_factor, m.profit_factor_infinite) },
          { label: "Win rate", value: pct(m.win_rate) },
          { label: "Return", value: pct(m.return_pct, 2) },
          { label: "Max drawdown", value: pct(m.max_drawdown_pct, 2) },
          { label: "Trades", value: m.total_trades.toLocaleString("en-US") },
          { label: "Trades a day", value: num(m.trades_per_day) },
          { label: "Alpha a year", value: pct(fit?.alpha_pct), note: alphaNote(fit) },
          { label: "Beta", value: num(fit?.beta), note: "1 moves like holding Nifty, 0 ignores it" },
        ]} />
        <div className="mt-2"><Note>A day&apos;s result is the average of the group, with the same amount in every trade and no compounding, so {r.rows.length} stocks that move together on one day count once. {SURVIVORS_NOTE}</Note></div>
      </section>
      <details>
        <summary className="cursor-pointer text-[15px]">Every stock, in name order. {r.rows.filter((s) => s.return_pct > 0).length} of {r.rows.length} made money</summary>
        <p className="mt-2 text-[14.5px] text-dim">Some look good by luck. A stock picked from this table is not proof of an edge.</p>
        <div className="table-wrap mt-2">
          <table className="table">
            <thead><tr><th>Stock</th><th className="text-right!">Trades</th><th className="text-right!">Return</th></tr></thead>
            <tbody>
              {r.rows.map((s) => (
                <tr key={s.symbol}>
                  <td>{s.symbol}{s.note && <span className="text-caution">, not tested: {s.note}</span>}</td>
                  <td className="num text-right">{s.trades}</td>
                  <td className={`num text-right ${s.return_pct < 0 ? "text-loss" : ""}`}>{pct(s.return_pct, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
