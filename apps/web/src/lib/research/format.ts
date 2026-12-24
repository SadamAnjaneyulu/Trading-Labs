/**
 * Plain text summaries of research results, for the in app agent's context and for MCP and API clients.
 * Pure functions, unit tested. Every combination keeps its row; long tables are paged, never ranked.
 */
import type { BacktestResult, DeepStatsResult, FundedRun, OrderBookStudy, ScoreResult, ScoreSegment, Seven, SeriesStatsResult, RelationshipResult, TimeProfileResult, ValidateResult } from "@/lib/engine";
import { withinDay, type CutComparison } from "./lookahead";
import type { FutureTest } from "@/lib/codeRunner";

const r2 = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const na = (v: number | null | undefined, suffix = "") => (r2(v) === null ? "n/a" : `${r2(v)}${suffix}`);

export function seven(m: Seven | null | undefined): string {
  if (!m || !m.total_trades) return "no trades";
  const pf = m.profit_factor_infinite ? "inf" : na(m.profit_factor);
  return `trades ${m.total_trades} win ${na(m.win_rate, "%")} pf ${pf} sharpe ${na(m.sharpe)} ret ${na(m.return_pct, "%")} dd ${na(m.max_drawdown_pct, "%")} tpd ${na(m.trades_per_day)}`;
}

/** Parameters that change across the grid; the fixed ones are printed once. */
export function gridKeys(rows: { params: Record<string, unknown> }[]): string[] {
  return Object.keys(rows[0]?.params ?? {}).filter((k) => new Set(rows.map((x) => String(x.params[k]))).size > 1);
}

function fixedParams(rows: { params: Record<string, unknown> }[]): string {
  const g = gridKeys(rows);
  return JSON.stringify(Object.fromEntries(Object.entries(rows[0]?.params ?? {}).filter(([k]) => !g.includes(k))));
}

const label = (p: Record<string, unknown>, g: string[]) => (g.length ? g.map((k) => `${k}=${p[k]}`).join(" ") : "single");

export type Page = { offset: number; limit: number };
const pageNote = (total: number, p: Page, runId?: string) => {
  const end = Math.min(total, p.offset + p.limit);
  if (p.offset === 0 && end >= total) return "";
  return `\nRows ${p.offset + 1} to ${end} of ${total}.${runId ? ` More with get_research_run id ${runId}, offset ${end}.` : " The full table is on the page."}`;
};

export function summariseBacktest(r: BacktestResult, page: Page = { offset: 0, limit: 25 }, runId?: string): string {
  const g = gridKeys(r.rows);
  const lines = r.rows.slice(page.offset, page.offset + page.limit).map((x, i) => {
    const m = x.metrics as Seven;
    return `${page.offset + i + 1}. ${label(x.params, g)} | ${seven(m)} | ambiguous bars ${x.ambiguous_bars ?? "n/a"}`;
  });
  return `Ran ${r.template}: ${r.combinations} combination${r.combinations === 1 ? "" : "s"} on ${r.bars} bars, ${r.sessions} sessions, ${r.first_session} to ${r.last_session}.${runId ? ` Run id ${runId}.` : ""}
Fixed parameters: ${fixedParams(r.rows)}
Execution: ${JSON.stringify(r.execution)}
${lines.join("\n")}${pageNote(r.rows.length, page, runId)}`;
}

export type OosLookInfo = { looksBefore: number };

export function oosNote(o: OosLookInfo): string {
  return o.looksBefore > 0
    ? `CONTAMINATED OOS: this out of sample window on this series was looked at ${o.looksBefore} time${o.looksBefore === 1 ? "" : "s"} before. It cannot count as independent evidence.`
    : "First look at this out of sample window on this series. It stays independent only if nothing is chosen or changed because of it.";
}

export function summariseValidation(r: ValidateResult, oos: OosLookInfo, page: Page = { offset: 0, limit: 25 }, runId?: string): string {
  const g = gridKeys(r.rows);
  const head = [
    `Validated ${r.template}: ${r.combinations} combination${r.combinations === 1 ? "" : "s"}, in sample ${r.in_sample.first} to ${r.in_sample.last} (${r.in_sample.sessions} sessions), out of sample ${r.out_of_sample.first} to ${r.out_of_sample.last} (${r.out_of_sample.sessions} sessions).${runId ? ` Run id ${runId}.` : ""}`,
    oosNote(oos),
    `Fixed parameters: ${fixedParams(r.rows)}`,
    `Deflated Sharpe: ${r.deflated_sharpe.n_trials} trials, null best annual Sharpe ${na(r.deflated_sharpe.null_best_sharpe_annual)}.`,
    "skipped" in r.pbo && r.pbo.skipped
      ? `PBO skipped: ${r.pbo.skipped}.`
      : `PBO ${na(("pbo" in r.pbo ? r.pbo.pbo : null) as number | null)} over ${"n_splits" in r.pbo ? r.pbo.n_splits : "?"} splits (share of splits where the in sample winner ranked in the bottom half out of sample).`,
  ];
  const wf = r.walk_forward;
  if (wf) {
    head.push(
      `Walk forward (${wf.mode}, ${wf.n_folds} folds inside in sample, pick by ${wf.select_by}): WFE ${na(wf.efficiency?.wfe)}, positive test folds ${wf.efficiency?.oos_positive_folds ?? 0} of ${wf.n_folds}, ${wf.distinct_choices} distinct picks. Stitched test: ${seven(wf.stitched_test)}`,
    );
  }
  if (r.regimes && "skipped" in r.regimes) head.push(`Regimes skipped: ${r.regimes.skipped}.`);
  const lines = r.rows.slice(page.offset, page.offset + page.limit).map((x, i) => {
    let s = `${page.offset + i + 1}. ${label(x.params, g)} | IS ${seven(x.in_sample)} | OOS ${seven(x.out_of_sample)} | DSR ${na(x.dsr)}`;
    if (x.cost_stress?.length)
      s += ` | cost stress ${x.cost_stress.map((c) => `+${c.extra_cost_per_trade}: IS pf ${c.in_sample.profit_factor_infinite ? "inf" : na(c.in_sample.profit_factor)} sharpe ${na(c.in_sample.sharpe)}`).join(", ")}`;
    if (x.monte_carlo?.runs)
      s += ` | MC dd p50 ${na(x.monte_carlo.reshuffled_max_drawdown_pct.p50, "%")} p95 ${na(x.monte_carlo.reshuffled_max_drawdown_pct.p95, "%")}, P(loss) ${na(x.monte_carlo.bootstrap_prob_loss, "%")}`;
    if (x.regimes)
      s += ` | IS regimes ${Object.entries(x.regimes.in_sample).map(([k, v]) => `${k} ${v.total_trades}t pf ${v.profit_factor_infinite ? "inf" : na(v.profit_factor)}`).join(", ")}`;
    return s;
  });
  return `${head.join("\n")}\n${lines.join("\n")}${pageNote(r.rows.length, page, runId)}`;
}

/** With `strongest`, a long profile gives that many buckets by size of t, so the ones that matter are not cut off by the clock. */
export function summariseProfile(r: TimeProfileResult, page: Page = { offset: 0, limit: 120 }, runId?: string, strongest?: number): string {
  const flagged = r.buckets.filter((b) => b.flagged).map((b) => b.bucket);
  const head = [
    `${r.group === "time_of_day" ? `${r.bucket_minutes} minute time of day` : "Weekday"} profile in ${r.tz}, ${r.return_kind} returns, ${r.sessions} sessions ${r.first_session} to ${r.last_session}, ${r.tests} buckets tested.${runId ? ` Run id ${runId}.` : ""}`,
    r.is_end ? `In sample to ${r.is_end}, out of sample after.` : "No out of sample split: every session is in sample.",
    flagged.length
      ? `Flagged at false discovery rate ${r.fdr_alpha}: ${flagged.join(", ")}.${r.is_end ? ` Same sign out of sample: ${r.flagged_and_held_out_of_sample} of ${flagged.length}.` : ""}`
      : `No bucket passes the false discovery rate of ${r.fdr_alpha}: no time bias beyond what chance across ${r.tests} buckets would produce.`,
    "bucket | n | mean bps | t | q | hit% | OOS mean bps | OOS t",
  ];
  const top = strongest && r.buckets.length > strongest * 2;
  if (top) head.splice(-1, 0, `The ${strongest} strongest of ${r.tests} buckets by |t|, picked after seeing the results, so read them only next to the false discovery line above. The page shows every bucket.`);
  const shown = top
    ? [...r.buckets].sort((a, b) => Math.abs(b.in_sample.t_stat ?? 0) - Math.abs(a.in_sample.t_stat ?? 0)).slice(0, strongest)
    : r.buckets.slice(page.offset, page.offset + page.limit);
  const lines = shown.map((b) => {
    const i = b.in_sample;
    const o = b.out_of_sample;
    return `${b.bucket}${b.flagged ? "*" : ""} | ${i.n} | ${na(i.mean_bps)} | ${na(i.t_stat)} | ${na(i.q_value)} | ${na(i.hit_rate)} | ${o ? na(o.mean_bps) : "-"} | ${o ? na(o.t_stat) : "-"}`;
  });
  return `${head.join("\n")}\n${lines.join("\n")}${top ? "" : pageNote(r.buckets.length, page, runId)}`;
}

export function summariseOrderBook(r: OrderBookStudy, runId?: string): string {
  const c = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
  const passed = r.rows.filter((x) => x.passes);
  return [
    `Order book lean on ${r.symbol} perpetual, ${r.start} to ${r.end}, sampled every 5 minutes (${r.samples} samples), ${r.tests} tests.${runId ? ` Run id ${runId}.` : ""}`,
    r.missing_days.length ? `Days Binance does not have: ${r.missing_days.join(", ")}.` : "No missing days.",
    passed.length
      ? `${passed.length} of ${r.tests} pass |t| ${r.strict_t?.toFixed(2)}, the level that allows for ${r.tests} tests. This is a statistical link before spread, fees and funding, not a tested strategy.`
      : `None passes |t| ${r.strict_t?.toFixed(2) ?? "n/a"}, the level that allows for ${r.tests} tests: nothing here beyond what luck can produce.`,
    "band | next minutes | n | separate samples | rank corr | t | first half | second half | mean bps by fifth, most asks to most bids",
    ...r.rows.map((x) => `within ${x.band_pct}%${x.passes ? "*" : ""} | ${x.horizon_minutes} | ${x.n} | ${x.independent} | ${c(x.corr)} | ${na(x.t)} | ${c(x.first_half)} | ${c(x.second_half)} | ${x.fifths_bps?.map((v) => na(v)).join(", ") ?? "n/a"}`),
  ].join("\n");
}

function segment(name: string, s: ScoreSegment | undefined): string {
  if (!s) return "";
  let out = `${name}: ${seven(s)}`;
  if (s.dsr !== undefined) out += ` | PSR ${na(s.psr)} DSR ${na(s.dsr)} top 5 trades ${na(s.top5_share, "%")} of net`;
  if (s.cost_stress?.length) out += ` | cost stress ${s.cost_stress.map((c) => `+${c.extra_cost_per_trade}: pf ${c.profit_factor_infinite ? "inf" : na(c.profit_factor)} sharpe ${na(c.sharpe)}`).join(", ")}`;
  return out + "\n";
}

export function summariseScore(r: ScoreResult, oos?: OosLookInfo): string {
  let s = segment("All", r.all) + segment("In sample", r.in_sample) + segment("Out of sample", r.out_of_sample);
  if (r.out_of_sample && oos) s += oosNote(oos) + "\n";
  if (r.monte_carlo?.runs) {
    const m = r.monte_carlo;
    s += `Monte Carlo (${m.runs} runs on ${r.in_sample ? "in sample" : "all"} trades): actual max dd ${na(m.actual_max_drawdown_pct, "%")}, reshuffled p50 ${na(m.reshuffled_max_drawdown_pct.p50, "%")} p95 ${na(m.reshuffled_max_drawdown_pct.p95, "%")}; bootstrap return p5 ${na(m.bootstrap_return_pct.p5, "%")} p50 ${na(m.bootstrap_return_pct.p50, "%")}, P(loss) ${na(m.bootstrap_prob_loss, "%")}\n`;
  }
  s += `Trials counted for the deflated Sharpe: ${r.n_trials}.`;
  if (r.rejected_lines) s += ` ${r.rejected_lines} lines were not trades and were skipped.`;
  return s;
}

type StoredRow = { params?: Record<string, unknown>; metrics?: Seven; in_sample?: Seven; out_of_sample?: Seven; dsr?: number | null; bucket?: string };

/** A page of a stored run's rows: every combination (or bucket) keeps its line, in the order it was run. */
export function pageStoredRows(rows: StoredRow[], page: Page, runId: string): string {
  const withParams = rows.filter((r) => r.params) as { params: Record<string, unknown> }[];
  const g = gridKeys(withParams);
  const lines = rows.slice(page.offset, page.offset + page.limit).map((x, i) => {
    const n = page.offset + i + 1;
    if (x.bucket) return `${n}. ${JSON.stringify(x)}`;
    const p = x.params ? label(x.params, g) : "";
    if (x.in_sample) return `${n}. ${p} | IS ${seven(x.in_sample)} | OOS ${seven(x.out_of_sample)} | DSR ${na(x.dsr)}`;
    return `${n}. ${p} | ${seven(x.metrics)}`;
  });
  return `${g.length ? `Gridded: ${g.join(", ")}. Fixed: ${fixedParams(withParams)}\n` : ""}${lines.join("\n")}${pageNote(rows.length, page, runId)}`;
}

export type CodeCheckSummary = {
  passed: boolean;
  static: { ok: boolean; errors: { line: number | null; message: string }[]; warnings: { line: number | null; message: string }[]; params: Record<string, unknown> | null };
  smoke: { bars: number; trades: number } | null;
  lookahead: CutComparison[];
  within_day?: FutureTest;
  tests?: number;
  /** The same test at other parameter settings: the ends of the grid the user plans to run. */
  more?: { params: Record<string, unknown>; trades: number; lookahead: CutComparison[]; within_day?: FutureTest; run_error: string | null }[];
  run_error: string | null;
};

const at = (l: number | null) => (l ? `line ${l}: ` : "");

export function summariseCodeCheck(c: CodeCheckSummary, runId?: string): string {
  const out: string[] = [c.passed ? "Check PASSED. run_python_strategy may now run this exact code." : "Check FAILED. Fix the issues below and check the code again; run_python_strategy refuses this code."];
  for (const e of c.static.errors) out.push(`Error, ${at(e.line)}${e.message}`);
  for (const w of c.static.warnings) out.push(`Warning, ${at(w.line)}${w.message}`);
  if (c.static.params) out.push(`Declared PARAMS: ${JSON.stringify(c.static.params)}`);
  if (c.run_error) out.push(`Sandbox: ${c.run_error}`);
  if (c.smoke) out.push(`Smoke run: the code ran on ${c.smoke.bars} bars and made ${c.smoke.trades} trades.`);
  const cuts = [...c.lookahead.map((x) => ({ x, at: "" })), ...(c.more ?? []).flatMap((m) => m.lookahead.map((x) => ({ x, at: ` with ${JSON.stringify(m.params)}` })))];
  for (const m of c.more ?? []) if (m.run_error) out.push(`Sandbox with ${JSON.stringify(m.params)}: ${m.run_error}`);
  for (const { x, at: w } of cuts) {
    if (x.error) out.push(`Look ahead test${w}, cut before ${x.cut}: the code failed on the cut data: ${x.error}`);
    else if (x.only_in_full || x.only_in_cut)
      out.push(`Look ahead test${w}, cut before ${x.cut}: MISMATCH. ${x.only_in_full} trades only in the full run and ${x.only_in_cut} only in the cut run, out of ${x.compared_full} before the cut. The code reads bars it could not have seen. ${x.examples.join("; ")}`);
    else out.push(`Look ahead test${w}, cut before ${x.cut}: the ${x.compared_full} trades before the cut are identical.`);
  }
  if (c.within_day) out.push(withinDay(c.within_day, c.smoke?.trades ?? 0).text);
  for (const m of c.more ?? []) if (m.within_day) out.push(`With ${JSON.stringify(m.params)}. ${withinDay(m.within_day, m.trades).text}`);
  if (runId) out.push(`Run id ${runId}.`);
  return out.join("\n");
}

export type RerunSummary = {
  of: string;
  label: string;
  same: { data: boolean; engine: boolean; web: boolean; code: boolean; result: boolean };
  old: { data: string | null; engine: string | null; web: string };
  now: { data: string | null; engine: string | null; web: string };
  diff: { count: number; paths: string[] } | null;
};

const short = (s: string | null) => (s ? s.slice(0, 12) : "none");

export function summariseRerun(r: RerunSummary): string {
  const out = [
    r.same.result
      ? `Rerun of ${r.label} (${r.of}): the result reproduces exactly.`
      : `Rerun of ${r.label} (${r.of}): the result DIFFERS from the original.`,
    `Data: ${r.same.data ? `same bars (${short(r.now.data)})` : `changed, ${short(r.old.data)} then, ${short(r.now.data)} now`}`,
    `Engine build: ${r.same.engine ? `same (${short(r.now.engine)})` : `changed, ${short(r.old.engine)} then, ${short(r.now.engine)} now`}`,
    `Web build: ${r.same.web ? `same (${short(r.now.web)})` : `changed, ${short(r.old.web)} then, ${short(r.now.web)} now`}`,
  ];
  if (!r.same.code) out.push("Code: changed.");
  if (r.diff && r.diff.count) out.push(`${r.diff.count} stored numbers moved, for example at: ${r.diff.paths.join(", ")}. Values are not shown, so out of sample numbers stay unseen.`);
  return out.join("\n");
}

const n2 = (v: number | null | undefined, d = 2) => (v == null ? "n/a" : v.toFixed(d));

/** The deeper statistics of one combination, after its seven metrics. Pure. */
export function summariseDeep(x: Pick<DeepStatsResult, "metrics" | "deep">): string {
  const m = x.metrics, d = x.deep;
  const seven = `Total trades ${m.total_trades}, win rate ${n2(m.win_rate, 1)}%, profit factor ${m.profit_factor_infinite ? "infinite" : n2(m.profit_factor)}, Sharpe ${n2(m.sharpe)}, return ${n2(m.return_pct)}%, max drawdown ${n2(m.max_drawdown_pct)}%, trades per day ${n2(m.trades_per_day)}.`;
  if (!d.trades) return `${seven}\nNo trades, so no deeper statistics.`;
  return `${seven}
Deeper: Sortino ${n2(d.sortino)}; daily skew ${n2(d.daily_skew)}, excess kurtosis ${n2(d.daily_excess_kurtosis)}; trade skew ${n2(d.trade_skew)}, excess kurtosis ${n2(d.trade_excess_kurtosis)}; worst day ${d.worst_day_pct == null ? "n/a" : `${n2(d.worst_day_pct)}%`}, best day ${d.best_day_pct == null ? "n/a" : `${n2(d.best_day_pct)}%`}.
Kelly: win/loss ${n2(d.kelly_win_loss, 3)} of capital at risk per trade, continuous ${n2(d.kelly_leverage, 1)} times the current size (full Kelly on past data; the live edge is unknown).
Alpha ${d.alpha_pct == null ? "n/a" : `${n2(d.alpha_pct)}%`} a year (t ${n2(d.alpha_t, 1)}; under 2 could be luck). Beta to the instrument ${n2(d.beta, 3)}, correlation ${n2(d.correlation, 3)}, over ${d.beta_sessions ?? 0} sessions.`;
}

/** Market tests in words, with what each number points to. Pure. */
export function summariseSeriesStats(r: SeriesStatsResult): string {
  const h = r.hurst;
  const lean = h == null ? "n/a" : h < 0.45 ? "leans mean reverting" : h > 0.55 ? "leans trending" : "close to a random walk";
  const vr = r.variance_ratios
    .map((v) => `q=${v.q}: ratio ${n2(v.ratio, 3)}, z ${n2(v.z)}, p ${n2(v.p_value, 4)}${v.p_value != null && v.p_value < 0.05 ? (v.ratio! < 1 ? " (mean reversion)" : " (trend)") : ""}`)
    .join("; ");
  const hl = r.half_life;
  return `Log prices, ${r.level === "sessions" ? "one per session" : "every bar"}, ${r.points} points.
Hurst ${n2(h, 3)} (max lag ${r.max_lag}): ${lean}.
Variance ratios: ${vr}. A ratio below 1 points to mean reversion, above 1 to trend; p values are per lag, not corrected for testing several.
${daysLine(r)}Half life ${hl.half_life == null ? "none (no pull back to a mean)" : `${n2(hl.half_life, 1)} ${hl.unit}`}, slope ${n2(hl.slope, 6)}, Dickey Fuller t ${n2(hl.t_stat)} (about -2.86 is the 5% level with a constant).`;
}

const share = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

function daysLine({ days: d }: SeriesStatsResult): string {
  if (!d) return "";
  return `A normal day over ${d.sessions} sessions: ${d.range_pct_mean == null ? "" : `average range ${n2(d.range_pct_mean)}% of the open, `}middle day's range ${n2(d.range_pct_median)}% (9 days in 10 under ${n2(d.range_pct_90)}%), close to close move ${n2(d.move_pct_median_abs)}% either way (9 in 10 under ${n2(d.move_pct_90_abs)}%), up days ${share(d.up_day_share)}, closes above the open ${share(d.open_to_close_up_share)}, opening gap ${n2(d.gap_pct_median_abs)}%, gaps filled the same day ${share(d.gap_fill_share)}.\n`;
}

/** The lag, other than the same bar, that correlates most strongly and survives the adjustment for looking at many. */
export function bestLead(r: RelationshipResult) {
  return r.lags.filter((l) => l.lag !== 0 && l.corr != null && l.p_adjusted != null && l.p_adjusted < 0.05)
    .sort((a, b) => Math.abs(b.corr!) - Math.abs(a.corr!))[0];
}

export function leadText(r: RelationshipResult, a: string, b: string): string {
  if (!r.max_lag) return "Lead and lag were not checked.";
  const l = bestLead(r);
  if (!l) return `No lead or lag stands out: no other bar correlates beyond chance after checking ${r.tests} lags.`;
  const [first, second] = l.lag > 0 ? [b, a] : [a, b];
  return `${first} moved ${Math.abs(l.lag)} bar${Math.abs(l.lag) === 1 ? "" : "s"} before ${second} with correlation ${n2(l.corr, 3)} (first half ${n2(l.first_half, 3)}, second half ${n2(l.second_half, 3)}). ` +
    "A small correlation can pass on many bars and still be far too small to pay costs, and an index can look late only because its shares did not all trade at once.";
}

export function summariseRelationship(r: RelationshipResult, a: string, b: string): string {
  return `${a} against ${b}, ${r.first_session} to ${r.last_session}, ${r.sessions} sessions, ${r.returns} shared bar returns. The newest days were not read.
Correlation on the same bar ${n2(r.corr, 3)}, daily ${n2(r.daily_corr, 3)}, R squared ${n2(r.r_squared, 3)}. Beta of ${a} to ${b} ${n2(r.beta, 3)}.
By year: ${r.years.map((y) => `${y.year} ${n2(y.corr, 2)}`).join(", ")}.
${leadText(r, a, b)}
If one of them is a share inside the other index, part of the correlation is its own weight in it. Correlation is not a trading signal.`;
}

const pct = (v: number) => r2(v * 100);

/** Prop sim runs with the rates as percentages, under the column names used in chat. */
export function fundedRows(runs: FundedRun[]): Record<string, string | number | null | undefined>[] {
  return runs.map((r) => {
    const name = r.name.length > 40 ? `${r.name.slice(0, 37)}...` : r.name;
    if (r.error) return { name, error: r.error.slice(0, 100) };
    return {
      name, "pass %": pct(r.pass_rate), "pass 95% CI %": `${pct(r.pass_ci_low)} to ${pct(r.pass_ci_high)}`,
      "fail drawdown %": pct(r.fail_drawdown), "fail daily %": pct(r.fail_daily_limit), "timed out %": pct(r.timed_out),
      "median days to pass": r2(r.median_days_to_pass), "evals per funded": r2(r.evals_per_funded),
      "cost per funded": r2(r.cost_per_funded), "days to funded": r2(r.days_to_funded),
    };
  });
}

/** One short line per run, so all of them (ten lists and the combined one) reach the model. */
export function summariseFunded(runs: FundedRun[]): string {
  const rows = fundedRows(runs);
  const columns = Object.keys(rows.find((r) => !("error" in r)) ?? rows[0] ?? {});
  return [columns.join(" | "), ...rows.map((r) => ("error" in r ? `${r.name} | error: ${r.error}` : columns.map((c) => r[c] ?? "n/a").join(" | ")))].join("\n");
}
