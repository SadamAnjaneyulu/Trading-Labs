import { CHECK_STYLE, checkText, checksVerdict, ideaLines, STATUS_NAMES, STEP_NAMES, type IdeaInfo } from "@/lib/checks";
import type { ChecksResult } from "@/lib/engine";
import { num, pct, pf } from "@/lib/format";
import { monthlyReturns } from "@/lib/runView";
import { EquityCharts, Months } from "./ResultCharts";

const REGIMES: Record<string, string> = {
  low_vol: "Calm", mid_vol: "Medium volatility", high_vol: "Volatile", trend_up: "Rising trend", trend_down: "Falling trend",
};

export type ChecksView = ChecksResult & { idea?: IdeaInfo; code?: string };

/** The tests in order, then every metric and the charts of one version. A stored run and the agent's answer both show this. */
export function ChecksCard({ r, action }: { r: ChecksView; action?: React.ReactNode }) {
  // The button sits on the last step that ran, which is where the run stopped.
  const stoppedAt = r.steps.findLastIndex((s) => s.status !== "not_run");
  const m = r.report.metrics;
  const line = checksVerdict(r);
  const held = r.steps.at(-1)?.metrics;
  const metrics: [string, string, string | null][] = [
    ["Total trades", String(m.total_trades), held ? String(held.total_trades) : null],
    ["Win rate", pct(m.win_rate), held ? pct(held.win_rate) : null],
    ["Profit factor", pf(m.profit_factor, m.profit_factor_infinite), held ? pf(held.profit_factor, held.profit_factor_infinite) : null],
    ["Sharpe", num(m.sharpe), held ? num(held.sharpe) : null],
    ["Return", pct(m.return_pct, 2), held ? pct(held.return_pct, 2) : null],
    ["Max drawdown", pct(m.max_drawdown_pct, 2), held ? pct(held.max_drawdown_pct, 2) : null],
    ["Trades per day", num(m.trades_per_day), held ? num(held.trades_per_day) : null],
  ];
  const tiles: [string, string, string][] = [
    ["Deflated Sharpe", num(r.report.dsr), `Chance the edge is above luck, counting ${r.report.n_trials} ${r.report.n_trials === 1 ? "try" : "tries"}`],
    ["Overfitting", r.report.pbo == null ? "n/a" : pct(r.report.pbo * 100), r.report.pbo_note ?? "Chance that picking the top version was luck (PBO)"],
  ];
  const curve = r.curve ?? [];
  const capital = Number(r.execution?.capital);
  const regimes = Object.entries(r.report.regimes?.rows ?? {});
  return (
    <div className="mt-3 space-y-4">
      <p className={`rounded-[6px] border px-3 py-2 text-[14px] ${line.bad ? "border-loss/40 bg-loss/10 text-loss" : "border-line bg-panel"}`}>{line.text}</p>

      {r.idea && (
        <div className="text-[13px] text-dim">
          <ul className="space-y-1">{ideaLines(r.idea).map((t) => <li key={t}>{t}</li>)}</ul>
          <details className="mt-1">
            <summary className="cursor-pointer">Costs and settings used</summary>
            <ul className="mt-2 flex flex-wrap gap-2">
              {r.idea.settings.map((s) => <li key={s.name} className="chip">{`${s.name.replaceAll("_", " ")} ${s.value}, ${s.from}`}</li>)}
            </ul>
          </details>
        </div>
      )}

      <ol className="divide-y divide-line rounded-[10px] border border-line bg-panel">
        {r.steps.map((s, i) => (
          <li key={s.key} className="px-3 py-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className={s.status === "not_run" ? "text-mute" : "font-medium"}>{i + 1}. {STEP_NAMES[s.key]}</span>
              <span className={`text-[13px] ${CHECK_STYLE[s.status]}`}>
                {STATUS_NAMES[s.status]}{s.status === "fail" && r.go_past?.includes(s.key) ? ", you went on" : ""}
              </span>
            </div>
            {s.checks.length > 0 && (
              <ul className="num mt-1 text-[12px] text-dim">
                {s.checks.map((c) => <li key={c.name} className={c.status === "fail" ? "text-loss" : ""}>{checkText(c)}</li>)}
              </ul>
            )}
            {s.note && <p className="hint">{s.note}</p>}
            {i === stoppedAt && action}
          </li>
        ))}
      </ol>

      <div className="table-scroll overflow-x-auto rounded-[10px] border border-line bg-panel">
        <table className="table">
          <thead>
            <tr>
              <th>Metric</th>
              <th className="text-right!">{r.in_sample.first} to {r.in_sample.last}</th>
              {held && <th className="text-right!">Held back, {r.held_back.first} to {r.held_back.last}</th>}
            </tr>
          </thead>
          <tbody>
            {metrics.map(([k, a, b]) => (
              <tr key={k}>
                <td>{k}</td>
                <td className="num text-right">{a}</td>
                {held && <td className="num text-right">{b}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {curve.length > 0 && capital > 0 && (
        <div className="space-y-5">
          <EquityCharts trades={curve} capital={capital} total={m.total_trades} />
          <Months data={monthlyReturns(curve, capital)} />
          <p className="hint">In sample days only.{held ? " The held back days are in the table above." : " The held back days are not drawn."}</p>
        </div>
      )}

      <div className="grid gap-2 text-[13px] sm:grid-cols-2">
        {tiles.map(([k, v, hint]) => (
          <div key={k} className="rounded-[8px] border border-line bg-panel px-3 py-2">
            <div className="text-mute">{k}</div>
            <div className="num text-[15px]">{v}</div>
            <div className="hint">{hint}</div>
          </div>
        ))}
      </div>

      {regimes.length > 0 && (
        <div className="table-scroll overflow-x-auto rounded-[10px] border border-line bg-panel">
          <table className="table">
            <thead>
              <tr><th>Market state</th><th className="text-right!">Trades</th><th className="text-right!">Win rate</th><th className="text-right!">Profit factor</th><th className="text-right!">Net</th></tr>
            </thead>
            <tbody>
              {regimes.map(([k, v]) => (
                <tr key={k}>
                  <td>{REGIMES[k] ?? k}</td>
                  <td className="num text-right">{v.total_trades}</td>
                  <td className="num text-right">{pct(v.win_rate)}</td>
                  <td className="num text-right">{pf(v.profit_factor, v.profit_factor_infinite)}</td>
                  <td className="num text-right">{num(v.net_pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {r.code && (
        <details>
          <summary className="cursor-pointer text-[13px] text-dim">AI written code. The tests catch common look ahead and missing costs, not every bug.</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-raise p-3 text-[12px]">{r.code}</pre>
        </details>
      )}
    </div>
  );
}
