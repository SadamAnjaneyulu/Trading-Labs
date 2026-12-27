import { CHECK_STYLE, checkText, checksVerdict, examReady, ideaLines, lossNote, STATUS_NAMES, STEP_NAMES, type IdeaInfo } from "@/lib/checks";
import type { ChecksResult } from "@/lib/engine";
import { alphaNote, niceDay, num, pct, pf } from "@/lib/format";
import { monthlyReturns } from "@/lib/runView";
import { Icon } from "./Icon";
import { EquityCharts, Months } from "./ResultCharts";
import { Metrics, Note, Verdict } from "./ui";

const REGIMES: Record<string, string> = {
  low_vol: "Calm", mid_vol: "Medium volatility", high_vol: "Volatile", trend_up: "Rising trend", trend_down: "Falling trend",
};

export type ChecksView = ChecksResult & { idea?: IdeaInfo; code?: string };

/** Which days an exam used and why they count. */
const examLine = (e: NonNullable<ChecksResult["exam"]>) =>
  `${e.sessions} trading days, ${niceDay(e.first)} to ${niceDay(e.last)}. ${e.source === "unseen" ? "Nobody had seen them." : e.source === "new_days" ? `They came after the rule was frozen on ${niceDay(e.frozen!)}.` : "They had been seen before."}` +
  (e.different?.length ? ` You said this is a different kind of rule from: ${e.different.join("; ")}.` : "");

/** The tests in order, then every metric and the charts of one version. A stored run and the agent's answer both show this. */
export function ChecksCard({ r, action, sat }: { r: ChecksView; action?: React.ReactNode; sat?: "pass" | "fail" | null }) {
  // The button sits on the last step that ran, which is where the run stopped. The final exam has its choices on its own step.
  const ready = examReady(r), stoppedAt = ready ? r.steps.length - 1 : r.steps.findLastIndex((s) => s.status !== "not_run");
  const m = r.report.metrics;
  const own = checksVerdict(r);
  // The exam is a run of its own, so the run it came from says how it went.
  const line = sat && ready ? { bad: own.bad || sat === "fail", text: `${own.text.replace(" The final exam has not been taken.", "")} It ${sat === "pass" ? "passed" : "failed"} its final exam.` } : own;
  const held = r.steps.at(-1)?.metrics, after = r.exam ? "Exam days" : "Held back days";
  const pair = (label: string, show: (x: typeof m) => string) => ({ label, value: show(m), note: held ? `${after}: ${show(held)}` : undefined });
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
  const fit = r.report.market, heldFit = r.steps.at(-1)?.market;
  if (fit !== undefined) metrics.push(
    { label: "Alpha a year", value: pct(fit?.alpha_pct), note: `${alphaNote(fit)}${heldFit ? `. ${after}: ${pct(heldFit.alpha_pct)}, ${alphaNote(heldFit)}` : ""}` },
    { label: "Beta", value: num(fit?.beta), note: `1 moves like holding the instrument, 0 ignores it${heldFit ? `. ${after}: ${num(heldFit.beta)}` : ""}` },
  );
  const regimes = Object.entries(r.report.regimes?.rows ?? {});
  const best = r.report.without_best_days, hours = r.report.by_hour ?? [], shuffled = r.report.shuffled_dates;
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
        <h3 className="mb-2.5 text-[18px] font-bold tracking-[-0.01em]">The six tests, in order</h3>
        <ol className="divide-y divide-line-soft overflow-hidden rounded-[10px] border border-line bg-panel" style={{ boxShadow: "var(--shadow-panel)" }}>
          {r.steps.map((s, i) => (
            <li key={s.key} className="relative flex gap-3.5 px-4 py-3.5 transition-colors hover:bg-raise/35">
              <div className="flex flex-col items-center">
                <span aria-hidden className={`grid size-6 flex-none place-items-center rounded-full border text-[12.5px] font-bold ${s.status === "pass" ? "border-gain/35 bg-gain-soft text-gain" : s.status === "fail" ? "border-loss/35 bg-loss-soft text-loss" : "border-line bg-raise text-dim"}`}>
                  {s.status === "pass" ? <Icon name="check" size={13} /> : s.status === "fail" ? <Icon name="close" size={12} /> : i + 1}
                </span>
                {i < r.steps.length - 1 && <span aria-hidden className="mt-1 w-px flex-1 bg-line" />}
              </div>
              <div className="min-w-0 flex-1 pb-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[15.5px]">
                  <span className={s.status === "not_run" ? "text-mute" : "font-semibold text-text"}><span className={s.status === "not_run" ? "sr-only" : ""}>{i + 1}. </span>{STEP_NAMES[s.key]}</span>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold ${
                    s.status === "pass" ? "border-gain/30 bg-gain-soft text-gain"
                    : s.status === "fail" ? "border-loss/30 bg-loss-soft text-loss"
                    : "border-line bg-desk text-mute"
                  } ${CHECK_STYLE[s.status]}`}>
                    {ready && s.key === "held_back" ? "Your choice" : STATUS_NAMES[s.status]}{s.status === "fail" && r.go_past?.includes(s.key) ? ", you went on" : ""}
                  </span>
                </div>
                {s.checks.length > 0 && (
                  <ul className="num mt-1.5 space-y-0.5 text-[14px] text-dim">
                    {s.checks.map((c) => <li key={c.name} className={c.status === "fail" ? "font-medium text-loss" : ""}>{checkText(c)}</li>)}
                  </ul>
                )}
                {r.exam && s.key === "held_back" && <p className="mt-1.5 text-[14px] text-dim">{examLine(r.exam)}</p>}
                {s.note && !(ready && s.key === "held_back") && <p className="hint mt-1">{s.note}</p>}
                {i === stoppedAt && <div className="mt-2">{action}</div>}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3 className="mb-2 text-[18px] font-semibold">Every metric <span className="num text-[14.5px] font-normal text-mute">{r.in_sample.first} to {r.in_sample.last}{held && `, ${after.toLowerCase()} ${r.held_back.first} to ${r.held_back.last}`}</span></h3>
        <Metrics items={metrics} />
      </section>

      {curve.length > 0 && capital > 0 && (
        <div className="space-y-6">
          <EquityCharts trades={curve} capital={capital} total={m.total_trades} />
          <Months data={monthlyReturns(curve, capital)} />
          <Note>These charts show the days the idea was built on, after costs.{held ? ` The ${after.toLowerCase()} are in the metrics above.` : " The held back days are not drawn, so they stay unseen."}</Note>
        </div>
      )}

      {(best || hours.length > 0 || shuffled) && (
        <section>
        <h3 className="mb-2 text-[18px] font-semibold">Is it a few days, one hour, or the days picked?</h3>
        {best && (
          <p className="text-[15px]">
            Net {num(best.net_pnl)} over {best.trading_days} trading days. Without the {best.days_removed} best days it is{" "}
            <span className={`num font-medium ${best.net_pnl_without <= 0 ? "text-loss" : ""}`}>{num(best.net_pnl_without)}</span>.
          </p>
        )}
        {shuffled && (
          <p className="text-[15px]">
            Random days did as well <span className={`num font-medium ${shuffled.shuffles_as_good_pct > 5 ? "text-loss" : ""}`}>{pct(shuffled.shuffles_as_good_pct)}</span>{" "}
            of {shuffled.runs} times. A trade averaged {pct(shuffled.trades_average_pct, 3)} on its own days and {pct(shuffled.shuffled_average_pct, 3)} on random ones,
            both measured by time alone, without stops, targets or charges.
          </p>
        )}
        {hours.length > 0 && (
          <div className="table-wrap mt-2">
            <table className="table">
              <thead>
                <tr><th>Hour entered (India time)</th><th className="text-right!">Trades</th><th className="text-right!">Net</th></tr>
              </thead>
              <tbody>
                {hours.map((h) => (
                  <tr key={h.hour}>
                    <td className="num">{String(h.hour).padStart(2, "0")}:00 to {String(h.hour).padStart(2, "0")}:59</td>
                    <td className="num text-right">{h.total_trades}</td>
                    <td className={`num text-right ${h.net_pnl < 0 ? "text-loss" : ""}`}>{num(h.net_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </section>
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
