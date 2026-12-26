import { checksVerdict, examReady, ideaLines, lossNote, STEP_NAMES, type IdeaInfo } from "@/lib/checks";
import type { CheckRow, CheckStep } from "@/lib/engine";
import type { ChecksResult } from "@/lib/engine";
import { alphaNote, niceDay, num, pct, pf } from "@/lib/format";
import { monthlyReturns } from "@/lib/runView";
import { Icon } from "./Icon";
import { EquityCharts, Months } from "./ResultCharts";
import { Verdict } from "./ui";

export const REGIMES: Record<string, string> = {
  low_vol: "Calm", mid_vol: "Medium volatility", high_vol: "Volatile", trend_up: "Rising trend", trend_down: "Falling trend",
};

export type ChecksView = ChecksResult & { idea?: IdeaInfo; code?: string };

/** Which days an exam used and why they count. */
const examLine = (e: NonNullable<ChecksResult["exam"]>) =>
  `${e.sessions} trading days, ${niceDay(e.first)} to ${niceDay(e.last)}. ${e.source === "unseen" ? "Nobody had seen them." : e.source === "new_days" ? `They came after the rule was frozen on ${niceDay(e.frozen!)}.` : "They had been seen before."}` +
  (e.different?.length ? ` You said this is a different kind of rule from: ${e.different.join("; ")}.` : "");

type Tone = "gain" | "loss" | "caution" | "mute";
const TONE_TEXT: Record<Tone, string> = { gain: "text-gain", loss: "text-loss", caution: "text-caution", mute: "text-mute" };
const TONE_DOT: Record<Tone, string> = { gain: "bg-gain", loss: "bg-loss", caution: "bg-caution", mute: "bg-line-strong" };

const SHORT: Record<string, string> = {
  return_pct: "Return", profit_factor: "Profit factor", changed_trades: "Trades changed", dsr: "Deflated Sharpe", pbo: "Overfit chance",
  top5: "Top 5 trades", null: "Beats luck", wfe: "Efficiency", luck: "Luck does as well", sharpe: "Sharpe", total_trades: "Trades", win_rate: "Win rate",
};
const OP: Record<string, string> = { ">": "above", ">=": "at least", "<=": "at most" };
const n2 = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
const whole = (x: number) => Math.round(x).toLocaleString("en-US");
const pctName = (name: string) => ["return_pct", "top5", "null", "luck", "win_rate"].includes(name);

/** A check in a few words: its name, value and pass mark. */
function shortCheck(c: CheckRow): string {
  const v = c.infinite ? "no losing trade" : c.value == null ? "not measured" : `${n2(c.value)}${pctName(c.name) ? "%" : ""}`;
  const need = c.limit == null ? "" : `, needs ${OP[c.op] ?? c.op} ${n2(c.limit)}${pctName(c.name) ? "%" : ""}`;
  return `${SHORT[c.name] ?? c.name} ${v}${need}`;
}

/** A tile's checks, the failed one first. */
const tileChecks = (s: CheckStep) => [...s.checks].sort((a, b) => Number(b.status === "fail") - Number(a.status === "fail"));

function stepTone(s: CheckStep, ready: boolean): Tone {
  if (s.status === "pass") return "gain";
  if (s.status === "fail") return "loss";
  if (s.status === "not_measured" || s.status === "contaminated") return "caution";
  return ready && s.key === "held_back" ? "caution" : "mute";
}

function Mark({ tone }: { tone: Tone }) {
  const cls = tone === "gain" ? "bg-gain-soft text-gain" : tone === "loss" ? "bg-loss-soft text-loss" : tone === "caution" ? "bg-caution/15 text-caution" : "bg-raise text-mute";
  return (
    <span aria-hidden className={`grid size-6 flex-none place-items-center rounded-full text-caption font-bold ${cls}`}>
      {tone === "gain" ? <Icon name="check" size={14} /> : tone === "loss" ? <Icon name="close" size={12} /> : tone === "caution" ? "!" : "·"}
    </span>
  );
}

/** A titled pane: the heading on the left, a short reading on the right. */
export function Pane({ title, aside, children, className = "" }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-[var(--r-pane)] border border-line bg-panel ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3">
        <h3 className="text-title font-semibold">{title}</h3>
        {aside && <span className="num text-label text-mute">{aside}</span>}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** The stress step's figures. Runs store them as metrics, or only as the two checks it is judged on. */
export function stressFigures(r: ChecksView): { return_pct: number | null; profit_factor: number | null; profit_factor_infinite?: boolean } | null {
  const st = r.steps.find((s) => s.key === "stress");
  if (!st || st.status === "not_run") return null;
  if (st.metrics) return st.metrics;
  const ret = st.checks.find((c) => c.name === "return_pct"), pfc = st.checks.find((c) => c.name === "profit_factor");
  if (!ret && !pfc) return null;
  return { return_pct: ret?.value ?? null, profit_factor: pfc?.value ?? null, profit_factor_infinite: pfc?.infinite };
}

type Doubt = { tone: Tone; name: string; line: string; value: string };

/** Ways this result could be luck or a fluke, each read from the run's own numbers. Nothing is listed that the run did not measure. */
export function doubts(r: ChecksView): Doubt[] {
  const out: Doubt[] = [];
  const m = r.report.metrics;
  const stress = r.steps.find((s) => s.key === "stress"), x = stressFigures(r);
  if (stress && x) {
    const base = m.return_pct ?? 0, after = x.return_pct ?? 0;
    const tone: Tone = stress.status === "fail" || after <= 0 ? "loss" : base > 0 && after < base / 2 ? "caution" : "gain";
    out.push({ tone, name: "Costs", line: `At ${r.stress_multiple || 2} times the costs, return is ${pct(after, 2)} and profit factor ${pf(x.profit_factor, x.profit_factor_infinite)}.`, value: pf(x.profit_factor, x.profit_factor_infinite) });
  }
  const top5 = r.steps.flatMap((s) => s.checks).find((c) => c.name === "top5" && c.value != null);
  if (top5?.value != null) {
    const tone: Tone = top5.status === "fail" ? "loss" : top5.value > 33 ? "caution" : "gain";
    out.push({ tone, name: "A few trades", line: `The best 5 of ${m.total_trades.toLocaleString("en-US")} trades make ${pct(top5.value)} of the profit.`, value: pct(top5.value, 0) });
  }
  const best = r.report.without_best_days;
  if (best) {
    const tone: Tone = best.net_pnl_without <= 0 ? "loss" : best.net_pnl > 0 && best.net_pnl_without < best.net_pnl / 2 ? "caution" : "gain";
    const kept = best.net_pnl > 0 ? (best.net_pnl_without / best.net_pnl) * 100 : null;
    out.push({ tone, name: "Best days", line: `Without the ${best.days_removed} best of ${best.trading_days} days, net is ${whole(best.net_pnl_without)} of ${whole(best.net_pnl)}.`, value: kept == null ? num(best.net_pnl_without, 0) : `${kept.toFixed(0)}% left` });
  }
  const sh = r.report.shuffled_dates;
  if (sh) {
    const tone: Tone = sh.shuffles_as_good_pct > 5 ? "loss" : sh.shuffles_as_good_pct > 1 ? "caution" : "gain";
    out.push({ tone, name: "Random days", line: `Random days did as well ${pct(sh.shuffles_as_good_pct)} of ${sh.runs.toLocaleString("en-US")} times.`, value: pct(sh.shuffles_as_good_pct) });
  }
  const vol = ["low_vol", "mid_vol", "high_vol"].map((k) => [k, r.report.regimes?.rows?.[k]] as const).filter(([, v]) => v);
  const volSum = vol.reduce((a, [, v]) => a + Math.max(0, v!.net_pnl), 0);
  if (vol.length > 1 && volSum > 0) {
    const [k, v] = vol.reduce((a, b) => (b[1]!.net_pnl > a[1]!.net_pnl ? b : a));
    const share = (Math.max(0, v!.net_pnl) / volSum) * 100, losing = vol.filter(([, x]) => x!.net_pnl < 0).map(([key]) => REGIMES[key].toLowerCase());
    const tone: Tone = losing.length ? "caution" : share > 60 ? "caution" : "gain";
    out.push({ tone, name: "One kind of market", line: losing.length ? `It lost money in ${losing.join(" and ")} markets.` : `${REGIMES[k]} days make ${share.toFixed(0)}% of the profit.`, value: `${share.toFixed(0)}%` });
  }
  const hours = r.report.by_hour ?? [], hourSum = hours.reduce((a, h) => a + Math.max(0, h.net_pnl), 0);
  if (hours.length > 1 && hourSum > 0) {
    const top = hours.reduce((a, b) => (b.net_pnl > a.net_pnl ? b : a)), share = (Math.max(0, top.net_pnl) / hourSum) * 100;
    const hh = String(top.hour).padStart(2, "0");
    out.push({ tone: share > 60 ? "caution" : "gain", name: "One hour", line: `Trades entered ${hh}:00 to ${hh}:59 India time make ${share.toFixed(0)}% of the profit.`, value: `${share.toFixed(0)}%` });
  }
  const exam = r.steps.at(-1);
  if (exam?.key === "held_back") {
    const t: Record<CheckStep["status"], [Tone, string, string]> = {
      not_run: ["gain", `Nobody has looked at ${r.held_back.first} to ${r.held_back.last}.`, "Unseen"],
      contaminated: ["caution", `The held back days were seen before, so they prove nothing new.`, "Seen"],
      pass: ["gain", `It held up on ${r.exam?.sessions ?? r.held_back.sessions} days it was not built on.`, "Passed"],
      fail: ["loss", `It did not hold up on ${r.exam?.sessions ?? r.held_back.sessions} days it was not built on.`, "Failed"],
      not_measured: ["caution", "The held back days could not be measured.", "Unmeasured"],
    };
    const [tone, line, value] = t[exam.status];
    out.push({ tone, name: "Final exam", line, value });
  }
  return out;
}

/** The research stages this version has passed through, read from its steps. */
function stages(r: ChecksView, ready: boolean) {
  const [bt, ...rest] = r.steps, mid = rest.slice(0, -1), exam = r.steps.at(-1);
  const passed = mid.filter((s) => s.status === "pass").length;
  const midTone: Tone = mid.some((s) => s.status === "fail") ? "loss" : mid.every((s) => s.status === "pass") ? "gain" : mid.some((s) => s.status === "not_measured" || s.status === "contaminated") ? "caution" : "mute";
  return [
    { name: "Idea", sub: r.idea ? `try ${r.idea.tries}` : `version ${r.combination} of ${r.combinations}`, tone: "gain" as Tone, now: false },
    { name: "Backtest", sub: bt ? STATUS_WORD[bt.status] : "not run", tone: bt ? stepTone(bt, ready) : "mute", now: false },
    { name: "Checks", sub: `${passed} of ${mid.length} passed`, tone: midTone, now: !ready && midTone === "mute" },
    { name: "Final exam", sub: !exam ? "not run" : ready ? "your choice" : exam.status === "not_run" ? "locked" : STATUS_WORD[exam.status], tone: exam ? stepTone(exam, ready) : "mute", now: ready },
  ];
}
export const STATUS_WORD: Record<CheckStep["status"], string> = { pass: "passed", fail: "failed", not_run: "not run", not_measured: "not measured", contaminated: "seen before" };

/** The six checks as tiles, with the next button under the step where the run stopped. */
export function CheckTiles({ r, action, label = true }: { r: ChecksView; action?: React.ReactNode; label?: boolean }) {
  const ready = examReady(r), stoppedAt = ready ? r.steps.length - 1 : r.steps.findLastIndex((s) => s.status !== "not_run");
  const passed = r.steps.filter((s) => s.status === "pass").length;
  return (
    <section className="rounded-[var(--r-pane)] border border-line bg-panel">
      <div className="flex items-baseline justify-between gap-4 border-b border-line px-4 py-3">
        <h3 className="text-title font-semibold">Checks</h3>
        <span className="num text-label text-mute">{passed} of {r.steps.length} passed</span>
      </div>
      <ol className="-mb-px -mr-px grid @xl:grid-cols-2 @4xl:grid-cols-3">
        {r.steps.map((s, i) => {
          const tone = stepTone(s, ready), cs = tileChecks(s), quiet = (ready && s.key === "held_back") || s.status === "not_run";
          return (
            <li key={s.key} className="flex gap-3 border-b border-r border-line px-4 py-3">
              <Mark tone={tone} />
              <div className="min-w-0">
                <b className={`block text-body font-semibold ${tone === "mute" ? "text-mute" : ""}`}><span className="sr-only">{i + 1}. </span>{STEP_NAMES[s.key]}</b>
                {quiet || !cs.length ? (
                  <span className="num block text-label text-dim">{ready && s.key === "held_back" ? "Your choice" : s.status === "not_run" ? "Not run" : STATUS_WORD[s.status]}</span>
                ) : cs.map((c, k) => (
                  <span key={c.name} className={`num block ${k ? "text-caption" : "text-label"} ${c.status === "fail" ? "text-loss" : k ? "text-mute" : "text-dim"}`}>{shortCheck(c)}</span>
                ))}
                {s.status === "fail" && r.go_past?.includes(s.key) && <span className="block text-caption text-caution">You went on</span>}
                {s.note && !quiet && <span className="block text-caption text-mute">{s.note}</span>}
                {r.exam && s.key === "held_back" && <span className="num block text-caption text-mute">{examLine(r.exam)}</span>}
              </div>
            </li>
          );
        })}
      </ol>
      {action && stoppedAt >= 0 && (
        <div className="border-t border-line px-4 py-3">
          {label && <p className="mb-2 text-label font-medium text-dim">{STEP_NAMES[r.steps[stoppedAt].key]}</p>}
          {action}
        </div>
      )}
    </section>
  );
}

/** The tests in order, then every metric and the charts of one version. A stored run and the agent's answer both show this. */
export function ChecksCard({ r, action, sat }: { r: ChecksView; action?: React.ReactNode; sat?: "pass" | "fail" | null }) {
  const ready = examReady(r);
  const m = r.report.metrics;
  const own = checksVerdict(r);
  // The exam is a run of its own, so the run it came from says how it went.
  const line = sat && ready ? { bad: own.bad || sat === "fail", text: `${own.text.replace(" The final exam has not been taken.", "")} It ${sat === "pass" ? "passed" : "failed"} its final exam.` } : own;
  const held = r.steps.at(-1)?.metrics, after = r.exam ? "Exam days" : "Held back";
  const signed = (v: number | null | undefined, dp = 2) => (v == null ? "n/a" : `${v > 0 ? "+" : ""}${v.toFixed(dp)}%`);
  const money = (v: number | null | undefined) => (v == null ? "" : v > 0 ? "text-gain" : v < 0 ? "text-loss" : "");
  const strip: { label: string; value: string; tone?: string; foot?: string }[] = [
    { label: "Sharpe", value: num(m.sharpe), foot: held ? `${after} ${num(held.sharpe)}` : `deflated ${num(r.report.dsr)} after ${r.report.n_trials} ${r.report.n_trials === 1 ? "try" : "tries"}` },
    { label: "Profit factor", value: pf(m.profit_factor, m.profit_factor_infinite), foot: held ? `${after} ${pf(held.profit_factor, held.profit_factor_infinite)}` : undefined },
    { label: "Win rate", value: pct(m.win_rate), foot: `of ${m.total_trades.toLocaleString("en-US")} trades` },
    { label: "Return", value: signed(m.return_pct), tone: money(m.return_pct), foot: held ? `${after} ${signed(held.return_pct)}` : undefined },
    { label: "Max drawdown", value: m.max_drawdown_pct == null ? "n/a" : `-${Math.abs(m.max_drawdown_pct).toFixed(2)}%`, tone: m.max_drawdown_pct ? "text-loss" : "", foot: held ? `${after} -${Math.abs(held.max_drawdown_pct ?? 0).toFixed(2)}%` : undefined },
    { label: "Trades per day", value: num(m.trades_per_day), foot: held ? `${after} ${num(held.trades_per_day)}` : undefined },
  ];
  const more = [
    { label: "Deflated Sharpe", value: num(r.report.dsr), note: `${r.report.n_trials} ${r.report.n_trials === 1 ? "try" : "tries"} counted` },
    { label: "Overfit chance", value: r.report.pbo == null ? "n/a" : pct(r.report.pbo * 100), note: r.report.pbo == null ? (r.report.pbo_note ?? undefined) : undefined },
  ];
  const fit = r.report.market, heldFit = r.steps.at(-1)?.market;
  if (fit !== undefined) more.push(
    { label: "Alpha a year", value: pct(fit?.alpha_pct), note: `${alphaNote(fit)}${heldFit ? `. ${after} ${pct(heldFit.alpha_pct)}` : ""}` },
    { label: "Beta", value: num(fit?.beta), note: heldFit ? `${after} ${num(heldFit.beta)}` : undefined },
  );
  const curve = r.curve ?? [];
  const capital = Number(r.execution?.capital);
  const regimes = Object.entries(r.report.regimes?.rows ?? {});
  const hours = r.report.by_hour ?? [];
  const risks = doubts(r), open = risks.filter((d) => d.tone === "loss" || d.tone === "caution").length;
  const idea = r.idea, lines = idea ? ideaLines(idea) : [];
  const understood = lines.find((t) => t.startsWith("Understood as"));
  const tags = idea ? [idea.instrument, `${idea.bars} bars`, ...(idea.hours ? [idea.hours] : []), `built on ${idea.window.in_sample.first} to ${idea.window.in_sample.last}`, `held back from ${idea.window.held_back.first}`]
    : [`${r.in_sample.first} to ${r.in_sample.last}`, `held back from ${r.held_back.first}`];
  return (
    <div className="@container mt-3 space-y-4">
      <Verdict bad={line.bad}>{line.text}</Verdict>
      {lossNote(r) && <p className="rounded-[var(--r-ctl)] border border-loss px-3 py-2 text-label text-loss">{lossNote(r)}</p>}

      <div className="flex flex-wrap items-center gap-2" aria-label="What was tested">
        {tags.map((t) => <span key={t} className="chip num">{t}</span>)}
      </div>
      {understood && <p className="text-body text-dim">{understood}</p>}
      {idea && (
        <details className="text-label text-dim">
          <summary className="cursor-pointer">Rule, data and costs used</summary>
          <ul className="mt-2 space-y-1">{lines.filter((t) => t !== understood).map((t) => <li key={t}>{t}</li>)}</ul>
          <ul className="mt-2 flex flex-wrap gap-2">
            {idea.settings.map((s) => <li key={s.name} className="chip">{`${s.name.replaceAll("_", " ")} ${s.value}, ${s.from}`}</li>)}
          </ul>
        </details>
      )}

      <ol className="grid grid-cols-2 overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel @xl:grid-cols-4" aria-label="Research stage">
        {stages(r, ready).map((s, i) => (
          <li key={s.name} className={`relative border-line px-4 py-2.5 ${i % 2 ? "" : "border-r"} @xl:border-r @xl:last:border-r-0 ${i < 2 ? "border-b @xl:border-b-0" : ""} ${s.now ? "bg-raise" : ""}`} aria-current={s.now ? "step" : undefined}>
            <span aria-hidden className={`absolute inset-x-0 top-0 h-[3px] ${s.tone === "mute" ? (s.now ? "bg-accent" : "bg-transparent") : TONE_DOT[s.tone]}`} />
            <b className={`block text-body font-semibold ${s.tone === "mute" && !s.now ? "text-mute" : ""}`}>{s.name}</b>
            <span className={`num text-caption ${s.tone === "mute" ? "text-mute" : TONE_TEXT[s.tone]}`}>{s.sub}</span>
          </li>
        ))}
      </ol>

      <CheckTiles r={r} action={action} />

      <dl className="grid grid-cols-2 overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel @xl:grid-cols-3 @5xl:grid-cols-6">
        {strip.map((x, i) => (
          <div key={x.label} className={`-mb-px -mr-px border-b border-r border-line px-4 py-3 ${i === 0 ? "bg-desk" : ""}`}>
            <dt className="text-label text-dim">{x.label}</dt>
            <dd className={`num mt-1 text-figure font-medium ${x.tone ?? ""}`}>{x.value}</dd>
            {x.foot && <dd className="num mt-1 text-caption text-mute">{x.foot}</dd>}
          </div>
        ))}
      </dl>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 rounded-[var(--r-pane)] border border-line bg-panel px-4 py-2.5">
        {more.map((x) => (
          <div key={x.label} className="flex items-baseline gap-2" title={x.note}>
            <dt className="text-label text-dim">{x.label}</dt>
            <dd className="num text-body font-medium">{x.value}</dd>
            {x.note && <dd className="text-caption text-mute">{x.note}</dd>}
          </div>
        ))}
      </dl>

      <div className="grid gap-4 @5xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        {curve.length > 0 && capital > 0 ? (
          <Pane title="Equity and drawdown" aside={`${r.in_sample.first} to ${r.in_sample.last}, after costs`}>
            <EquityCharts trades={curve} capital={capital} total={m.total_trades} />
          </Pane>
        ) : (
          <Pane title="Equity and drawdown"><p className="text-body text-mute">This run was stored before its trades were kept.</p></Pane>
        )}
        <Pane title="Why this could be fake" aside={risks.length ? `${open} open` : undefined}>
          {risks.length ? (
            <ul className="-my-1 divide-y divide-line-soft">
              {risks.map((d) => (
                <li key={d.name} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 py-2.5">
                  <span aria-hidden className={`mt-1.5 h-3 w-1 rounded-full ${TONE_DOT[d.tone]}`} />
                  <div className="min-w-0">
                    <b className="block text-body font-semibold">{d.name}</b>
                    <span className="block text-label text-dim">{d.line}</span>
                  </div>
                  <span className={`num text-label font-medium ${TONE_TEXT[d.tone]}`}>{d.value}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-body text-mute">This run has none of these measures stored.</p>}
        </Pane>
      </div>

      {curve.length > 0 && capital > 0 && <Pane title="Monthly returns" aside="%"><Months data={monthlyReturns(curve, capital)} title={null} /></Pane>}

      {(hours.length > 0 || regimes.length > 0) && (
        <div className="grid gap-4 @4xl:grid-cols-2">
          {hours.length > 0 && (
            <Pane title="By hour entered" aside="India time">
              <div className="-m-4 overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Hour</th><th className="text-right!">Trades</th><th className="text-right!">Net</th></tr></thead>
                  <tbody>
                    {hours.map((h) => (
                      <tr key={h.hour}>
                        <td className="num text-left!">{String(h.hour).padStart(2, "0")}:00 to {String(h.hour).padStart(2, "0")}:59</td>
                        <td className="num text-right">{h.total_trades}</td>
                        <td className={`num text-right ${h.net_pnl < 0 ? "text-loss" : ""}`}>{num(h.net_pnl)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Pane>
          )}
          {regimes.length > 0 && (
            <Pane title="By market state">
              <div className="-m-4 overflow-x-auto">
                <table className="table">
                  <thead><tr><th>State</th><th className="text-right!">Trades</th><th className="text-right!">Win rate</th><th className="text-right!">PF</th><th className="text-right!">Net</th></tr></thead>
                  <tbody>
                    {regimes.map(([k, v]) => (
                      <tr key={k}>
                        <td>{REGIMES[k] ?? k}</td>
                        <td className="num text-right">{v.total_trades}</td>
                        <td className="num text-right">{pct(v.win_rate)}</td>
                        <td className="num text-right">{pf(v.profit_factor, v.profit_factor_infinite)}</td>
                        <td className={`num text-right ${v.net_pnl < 0 ? "text-loss" : ""}`}>{num(v.net_pnl)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Pane>
          )}
        </div>
      )}

      {r.code && (
        <details>
          <summary className="cursor-pointer text-label text-dim">AI written code</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-[var(--r-pane)] border border-line bg-raise p-3 text-label">{r.code}</pre>
        </details>
      )}
    </div>
  );
}
