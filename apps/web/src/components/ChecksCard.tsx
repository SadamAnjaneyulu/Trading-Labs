import { CHECK_STYLE, checkText, checksVerdict, ideaLines, lossNote, STATUS_NAMES, STEP_NAMES, type IdeaInfo } from "@/lib/checks";
import type { ChecksResult } from "@/lib/engine";
import { alphaNote, num, pct, pf } from "@/lib/format";
import { monthlyReturns } from "@/lib/runView";
import { Icon } from "./Icon";
import { EquityCharts, Months } from "./ResultCharts";
import { Metrics, Note, Verdict } from "./ui";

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
  const pair = (label: string, show: (x: typeof m) => string) => ({ label, value: show(m), note: held ? `Held back days: ${show(held)}` : undefined });
  const metrics = [
    pair("Sharpe", (x) => num(x.sharpe)),
    pair("Profit factor", (x) => pf(x.profit_factor, x.profit_factor_infinite)),
    pair("Win rate", (x) => pct(x.win_rate)),
    pair("Return", (x) => pct(x.return_pct, 2)),
    pair("Max drawdown", (x) => pct(x.max_drawdown_pct, 2)),
    pair("Total trades", (x) => String(x.total_trades)),
    pair("Trades per day", (x) => num(x.trades_per_day)),
    { label: "Deflated Sharpe", value: num(r.report.dsr), note: `Chance the edge is above luck, counting ${r.report.n_trials} ${r.report.n_trials === 1 ? "try" : "tries"}` },
    { label: "Overfitting", value: r.report.pbo == null ? "n/a" : pct(r.report.pbo * 100), note: r.report.pbo_note ?? "Chance that picking the top version was luck (PBO)" },
  ];
  const curve = r.curve ?? [];
  const capital = Number(r.execution?.capital);
  const fit = r.report.market, after = r.steps.at(-1)?.market;
  if (fit !== undefined) metrics.push(
    { label: "Alpha a year", value: pct(fit?.alpha_pct), note: `${alphaNote(fit)}${after ? `. Held back days: ${pct(after.alpha_pct)}, ${alphaNote(after)}` : ""}` },
    { label: "Beta", value: num(fit?.beta), note: `1 moves like holding the instrument, 0 ignores it${after ? `. Held back days: ${num(after.beta)}` : ""}` },
  );
  const regimes = Object.entries(r.report.regimes?.rows ?? {});
  return (
    <div className="mt-3 space-y-6">
      <Verdict bad={line.bad}>{line.text}</Verdict>
      {lossNote(r) && <p className="rounded-[6px] border border-loss px-3 py-2 text-[14.5px] text-loss">{lossNote(r)}</p>}

      {r.idea && (
        <div className="text-[14.5px] text-dim">
          <ul className="space-y-1">{ideaLines(r.idea).map((t) => <li key={t}>{t}</li>)}</ul>
          <details className="mt-1">
            <summary className="cursor-pointer">Costs and settings used</summary>
            <ul className="mt-2 flex flex-wrap gap-2">
              {r.idea.settings.map((s) => <li key={s.name} className="chip">{`${s.name.replaceAll("_", " ")} ${s.value}, ${s.from}`}</li>)}
            </ul>
          </details>
        </div>
      )}

      <section>
        <h3 className="mb-2 text-[18px] font-semibold">The six tests, in order</h3>
        <ol className="divide-y divide-line-soft rounded-[8px] border border-line bg-panel">
          {r.steps.map((s, i) => (
            <li key={s.key} className="flex gap-3.5 px-4 py-3">
              <span aria-hidden className={`grid size-6 flex-none place-items-center rounded-full text-[13.5px] font-semibold ${s.status === "pass" ? "bg-gain-soft text-gain" : s.status === "fail" ? "bg-loss-soft text-loss" : "bg-raise text-dim"}`}>
                {s.status === "pass" ? <Icon name="check" size={15} /> : s.status === "fail" ? <Icon name="close" size={13} /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3 text-[16px]">
                  <span className={s.status === "not_run" ? "text-mute" : "font-medium"}><span className={s.status === "not_run" ? "sr-only" : ""}>{i + 1}. </span>{STEP_NAMES[s.key]}</span>
                  <span className={`text-[15px] font-medium ${CHECK_STYLE[s.status]}`}>
                    {STATUS_NAMES[s.status]}{s.status === "fail" && r.go_past?.includes(s.key) ? ", you went on" : ""}
                  </span>
                </div>
                {s.checks.length > 0 && (
                  <ul className="num mt-1 text-[14.5px] text-dim">
                    {s.checks.map((c) => <li key={c.name} className={c.status === "fail" ? "text-loss" : ""}>{checkText(c)}</li>)}
                  </ul>
                )}
                {s.note && <p className="hint">{s.note}</p>}
                {i === stoppedAt && action}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3 className="mb-2 text-[18px] font-semibold">Every metric <span className="num text-[14.5px] font-normal text-mute">{r.in_sample.first} to {r.in_sample.last}{held && `, held back ${r.held_back.first} to ${r.held_back.last}`}</span></h3>
        <Metrics items={metrics} />
      </section>

      {curve.length > 0 && capital > 0 && (
        <div className="space-y-6">
          <EquityCharts trades={curve} capital={capital} total={m.total_trades} />
          <Months data={monthlyReturns(curve, capital)} />
          <Note>These charts show the days the idea was built on, after costs.{held ? " The held back days are in the metrics above." : " The held back days are not drawn, so they stay unseen."}</Note>
        </div>
      )}

      {regimes.length > 0 && (
        <section>
        <h3 className="mb-2 text-[18px] font-semibold">Which market it worked in</h3>
        <div className="table-wrap">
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
        </section>
      )}

      {r.code && (
        <details>
          <summary className="cursor-pointer text-[14.5px] text-dim">AI written code. The tests catch common look ahead and missing costs, not every bug.</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-raise p-3 text-[14px]">{r.code}</pre>
        </details>
      )}
    </div>
  );
}
