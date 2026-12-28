import "server-only";
import type { Factors, PerformanceChart, RegimeChart, Surface, Depth, Comparison } from "./charts";
import type { Allocation, Monitor } from "./propDesk";
import type { Analysis, Day, Forecast, ForecastRequest, HestonParams, Slice } from "./live/types";
import type { DayInput } from "./live/day";

const ENGINE = process.env.ENGINE_URL ?? "http://localhost:8000";

export class EngineError extends Error {}
/** The engine did not answer in time; it may still be running and writing. */
export class EngineTimeoutError extends EngineError {}

async function post<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ENGINE}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.ENGINE_TOKEN ? { authorization: `Bearer ${process.env.ENGINE_TOKEN}` } : {}),
      },
      body: JSON.stringify(body),
      cache: "no-store",
      // Under the 300 s function limit on Vercel Hobby, so the user gets a message rather than a dropped request.
      signal: AbortSignal.timeout(280_000),
    });
  } catch (e) {
    if (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError"))
      throw new EngineTimeoutError("The quant engine did not answer in time. Try a smaller run.");
    throw new EngineError("The quant engine is not reachable. Check ENGINE_URL.");
  }
  if (!res.ok) {
    const j = await res.json().catch(() => null);
    const d = j?.detail;
    const msg = typeof d === "string" ? d : Array.isArray(d) ? d.map((e) => `${(e.loc ?? []).slice(1).join(".")}: ${e.msg}`).join("; ") : `Engine error ${res.status}`;
    throw new EngineError(msg);
  }
  return res.json() as Promise<T>;
}

export type EngineMetrics = {
  total_trades: number;
  win_rate: number;
  profit_factor: number | null;
  profit_factor_infinite: boolean;
  sharpe: number | null;
  return_pct: number;
  max_drawdown_pct: number;
  max_drawdown_usd: number;
  trades_per_day: number;
  days: number;
  skew: number;
  kurtosis: number;
  psr: number | null;
  null_best_sharpe: number | null;
  dsr: number | null;
  top1_share: number | null;
  top5_share: number | null;
  top10_share: number | null;
  longest_win_streak: number;
  longest_loss_streak: number;
  avg_win: number;
  avg_loss: number;
  net_pnl: number;
  rejected_lines: number;
  rejected_examples: string[];
};

export type FundedRun = {
  name: string;
  error?: string;
  contracts?: number[];
  from?: string;
  to?: string;
  n_sims: number;
  pass_rate: number;
  pass_ci_low: number;
  pass_ci_high: number;
  fail_drawdown: number;
  fail_daily_limit: number;
  timed_out: number;
  median_days_to_pass: number | null;
  avg_days_per_attempt: number;
  evals_per_funded: number | null;
  cost_per_funded: number | null;
  days_to_funded: number | null;
  median_days_to_funded: number | null;
  pool_days: number;
  pool_trading_days: number;
  capped_at_hard_limit: boolean;
  used_trade_level?: boolean;
  /** An instant funded account: only `funded` is filled, none of the pass figures. */
  instant?: boolean;
  /** What the engine could not check for this run. */
  notes?: string[];
  funded?: PayoutResult;
  /** Only on the first setup, and missing on runs stored before sizes were compared. */
  sizes?: {
    size: number; pass_rate: number; no_edge_pass_rate: number; median_days_to_pass: number | null;
    fail_drawdown: number; timed_out: number; cost_per_funded: number | null;
  }[];
};

export type TodayMeasure = { pass_rate: number; no_edge_pass_rate: number; fail_drawdown: number; fail_daily_limit: number; median_days_left: number | null };
export type TodayResult = {
  rows: { lists: string[]; choose: TodayMeasure; newer: TodayMeasure | null; breach_next_day: number }[];
  from: string; to: string; cut: string | null; shared_days: number; n_sims: number; notes: string[]; rejected_lines: Record<string, number>;
};

export type PayoutResult = {
  n_accounts: number;
  prob_any_payout: number;
  prob_any_payout_ci_low: number;
  prob_any_payout_ci_high: number;
  mean_payouts: number;
  mean_trader_total: number;
  median_trader_total: number;
  p90_trader_total: number;
  mean_days_to_first_payout: number | null;
  median_days_to_first_payout: number | null;
  breached: number;
  closed_after_max_payouts: number;
  survived_horizon: number;
  mean_days_alive: number;
  net_per_funded: number | null;
  net_per_eval_dollar: number | null;
  breached_before_payout: number;
  payout_reach: number[];
  payouts_hist: number[];
};

export type ParsedTrade = { ts: string; day: string; secs: number; pnl: number; mae: number | null; mfe: number | null };
export type LakeSeries = { market: string; symbol: string; timeframe: string; rows: number; first: string; last: string; sessions: number; bytes?: number };
/** A series on the Data page. rows, first, last and sessions are null until the engine has counted all of its years. */
export type StoredSeries = Pick<LakeSeries, "market" | "symbol" | "timeframe"> & {
  rows: number | null; first: string | null; last: string | null; sessions: number | null; bytes: number; from_year: number; to_year: number;
};
export type OptionExpiry = { market: string; underlying: string; expiry: string; bytes: number };
export type Holdings = { series: StoredSeries[]; options: OptionExpiry[]; uncounted: number; as_of: string };
export type ExpiryStrikes = {
  rows: number; first: string; last: string;
  strikes: { strike: number; call_bars: number; call_volume: number; put_bars: number; put_volume: number }[];
};
export type EngineFingerprint = { engine: string; data: { sha256: string; rows: number; first: string | null; last: string | null } };
export type BarsResult = { rows: number; truncated: boolean; columns: Record<string, (number | string | null)[]>; fingerprint?: EngineFingerprint };
export type CodeIssue = { line: number | null; col: number | null; code: string; message: string };
export type CodeCheckResult = { ok: boolean; errors: CodeIssue[]; warnings: CodeIssue[]; params: Record<string, unknown> | null; code_sha256: string };

export type PboResult = {
  pbo: number; n_splits: number; n_strategies: number; n_blocks: number;
  logits: number[]; median_oos_rank: number; prob_oos_loss: number;
};

export type RealityCheck = {
  best_index: number; best_mean: number; best_sharpe_annual: number; max_sharpe_annual: number;
  p_value: number; null_best_sharpe_p50: number; null_best_sharpe_p95: number; null_best_sharpe_p99: number;
  sharpe_percentile: number; n_boot: number; n_strategies: number;
};

async function get<T>(path: string, cacheSeconds?: number): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ENGINE}${path}`, {
      headers: process.env.ENGINE_TOKEN ? { authorization: `Bearer ${process.env.ENGINE_TOKEN}` } : {},
      ...(cacheSeconds ? { next: { revalidate: cacheSeconds } } : { cache: "no-store" as const }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    if (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError"))
      throw new EngineTimeoutError("The quant engine did not answer in time. Try a smaller run.");
    throw new EngineError("The quant engine is not reachable. Check ENGINE_URL.");
  }
  if (!res.ok) {
    const d = (await res.json().catch(() => null))?.detail;
    throw new EngineError(typeof d === "string" ? d : `Engine error ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export type BacktestMetrics = {
  total_trades: number; win_rate: number | null; profit_factor: number | null; profit_factor_infinite?: boolean;
  sharpe: number | null; return_pct: number | null; max_drawdown_pct: number | null; trades_per_day: number | null;
  net_pnl?: number | null; dsr?: number | null;
};
/** Regression of daily results on buying and holding the instrument. null: too little to fit. */
export type MarketFit = { alpha_pct: number; alpha_t: number | null; beta: number; correlation: number; sessions: number };
export type BacktestRow = { params: Record<string, string | number | boolean>; metrics: BacktestMetrics; exit_reasons: Record<string, number>; ambiguous_bars: number | null; market?: MarketFit | null };
export type BacktestTrade = { entry_ts: string; exit_ts: string; session?: string; side: "long" | "short"; entry: number; exit: number; reason: string; pnl: number; mae?: number; mfe?: number };
export type DeepStats = {
  trades: number; days?: number; sortino?: number | null; daily_skew?: number | null; daily_excess_kurtosis?: number | null;
  trade_skew?: number | null; trade_excess_kurtosis?: number | null; worst_day_pct?: number | null; best_day_pct?: number | null;
  kelly_win_loss?: number | null; kelly_leverage?: number | null; beta?: number | null; correlation?: number | null; beta_sessions?: number;
  alpha_pct?: number | null; alpha_t?: number | null;
};
export type DeepStatsResult = {
  template: string; params: Record<string, string | number | boolean>; bars: number; metrics: BacktestMetrics;
  exit_reasons: Record<string, number>; ambiguous_bars: number | null; deep: DeepStats; trades: BacktestTrade[]; total_trades: number;
  fingerprint?: EngineFingerprint;
};
export type VarianceRatio = { q: number; ratio: number | null; z: number | null; p_value: number | null };
export type SeriesStatsResult = {
  level: "bars" | "sessions"; points: number; max_lag: number; hurst: number | null; variance_ratios: VarianceRatio[];
  half_life: { slope: number | null; t_stat: number | null; half_life: number | null; unit: string }; fingerprint?: EngineFingerprint;
  /** Absent on runs stored before it was added. */
  days?: DayStats;
};
export type DayStats = {
  sessions: number; range_pct_mean?: number | null; range_pct_median: number | null; range_pct_90: number | null; move_pct_median_abs: number | null; move_pct_90_abs: number | null;
  up_day_share: number | null; open_to_close_up_share: number | null; gap_pct_median_abs: number | null; gap_fill_share: number | null;
};
export type RelationshipResult = {
  returns: number; sessions: number; first_session: string; last_session: string; corr: number | null; beta: number | null; r_squared: number | null;
  daily_corr: number | null; days: number; max_lag: number; tests: number;
  lags: { lag: number; n: number; corr: number | null; p_adjusted: number | null; first_half: number | null; second_half: number | null }[];
  years: { year: number; returns: number; corr: number | null }[];
  /** The two series, added by the desk. */
  pair?: [string, string];
  fingerprint?: EngineFingerprint;
};
export type EventRow = {
  horizon: number | "close"; events: number; sessions: number; mean_pct: number | null; median_pct: number | null; up_pct: number | null;
  normal_pct: number | null; excess_pct: number | null; t: number | null; p: number | null; p_adjusted: number | null;
  first_half_pct: number | null; second_half_pct: number | null; lead: boolean; years: { year: number; events: number; excess_pct: number }[];
};
export type EventStudy = {
  bars: number; sessions: number; first_session: string; last_session: string; intraday: boolean; events_flagged: number; tests: number; rows: EventRow[];
  fingerprint?: EngineFingerprint;
};
export type BacktestExecution = {
  point_value: number; contracts: number; cost_per_contract: number; slippage_points: number; fee_pct?: number;
  intrabar: "stop_first" | "target_first" | "skip"; capital: number; days_per_year?: 252 | 365;
  /** Set by the desk on perpetual results: funding payments are not part of the profit or loss. */
  funding_excluded?: boolean;
};
export type BacktestRequest = {
  market: string; symbol: string; timeframe: string; start?: string; end?: string; resample_minutes?: number; hours?: string;
  template: "opening_range_breakout" | "gap" | "ma_cross" | "rsi_reversion" | "time_slot" | "band_fade";
  params: Record<string, string | number | boolean | (string | number | boolean)[]>;
  execution: BacktestExecution;
};
export type BacktestResult = {
  template: string; combinations: number; bars: number; sessions: number; first_session: string; last_session: string;
  execution: BacktestExecution; rows: BacktestRow[]; trades: BacktestTrade[] | null; fingerprint?: EngineFingerprint;
};

export type Seven = {
  total_trades: number; win_rate: number | null; profit_factor: number | null; profit_factor_infinite?: boolean;
  sharpe: number | null; return_pct: number | null; max_drawdown_pct: number | null; trades_per_day: number | null; net_pnl?: number | null;
};
export type MonteCarlo = {
  runs: number; actual_max_drawdown_pct: number; actual_drawdown_percentile: number;
  reshuffled_max_drawdown_pct: { p50: number; p95: number; p99: number };
  reshuffled_longest_losing_run: { p50: number; p95: number };
  bootstrap_return_pct: { p5: number; p50: number; p95: number }; bootstrap_prob_loss: number;
};
export type RegimeCell = { total_trades: number; win_rate: number; profit_factor: number | null; profit_factor_infinite: boolean; avg_trade: number; net_pnl: number };
export type ValidateRow = {
  params: Record<string, string | number | boolean>; in_sample: Seven; out_of_sample: Seven; dsr: number | null; psr: number | null;
  ambiguous_bars: number | null;
  market?: { in_sample?: MarketFit | null; out_of_sample?: MarketFit | null };
  cost_stress?: { extra_cost_per_trade: number; in_sample: Seven; out_of_sample: Seven }[];
  monte_carlo?: MonteCarlo;
  regimes?: { in_sample: Record<string, RegimeCell>; out_of_sample: Record<string, RegimeCell> };
};
export type WalkForwardFold = { fold: number; train: [string, string]; test: [string, string]; chosen: Record<string, string | number | boolean> | null; train_value?: number | null; test_metrics?: Seven; note?: string };
export type ValidateResult = {
  template: string; combinations: number; bars: number; execution: BacktestExecution;
  in_sample: { first: string; last: string; sessions: number }; out_of_sample: { first: string; last: string; sessions: number };
  deflated_sharpe: { n_trials: number; trial_sharpe_sd_annual: number | null; null_best_sharpe_annual: number | null };
  pbo: (Omit<PboResult, "logits"> & { skipped?: undefined }) | { skipped: string };
  walk_forward?: {
    folds: WalkForwardFold[]; mode: string; select_by: string; n_folds: number; distinct_choices: number; stitched_test: Seven;
    efficiency: { wfe: number | null; mean_is_annual: number; mean_oos_annual: number; oos_positive_folds: number; folds: number } | null;
  };
  regimes?: { lookback_sessions: number; vol_cuts: [number, number]; rule: string } | { skipped: string };
  rows: ValidateRow[];
  fingerprint?: EngineFingerprint;
};
export type MlDiag = { predictions: number; hit_rate: number | null; information_coefficient: number | null };
export type MlModelRow = {
  model_settings: Record<string, number>; intraday_label?: boolean; feature_weight: Record<string, number | null>;
  diagnostics: { in_sample: MlDiag; out_of_sample: MlDiag }; fits: Record<string, unknown>[];
};
export type MlResult = Omit<ValidateResult, "template"> & {
  kind: "ml"; mode: "signal" | "filter"; model: string; features: Record<string, string>; rules: Record<string, unknown>;
  models: MlModelRow[]; unfiltered?: { in_sample: Seven; out_of_sample: Seven };
};
export type BucketStats = { n: number; mean_bps: number | null; sd_bps: number | null; t_stat: number | null; p_value: number | null; hit_rate: number | null; q_value?: number };
export type TimeProfileResult = {
  group: "time_of_day" | "weekday"; bucket_minutes: number | null; tz: string; return_kind: string; fdr_alpha: number; tests: number;
  sessions: number; first_session: string; last_session: string; is_end: string | null;
  flagged_in_sample: number; flagged_and_held_out_of_sample: number | null;
  buckets: { bucket: string; in_sample: BucketStats; out_of_sample: BucketStats | null; flagged: boolean; small_sample: boolean; held_out_of_sample?: boolean }[];
  fingerprint?: EngineFingerprint;
};
export type ScoreSegment = Seven & { psr?: number | null; dsr?: number | null; top5_share?: number | null; longest_loss_streak?: number; cost_stress?: (Seven & { extra_cost_per_trade: number })[] };
export type ScoreResult = {
  all: ScoreSegment; in_sample?: ScoreSegment; out_of_sample?: ScoreSegment; monte_carlo?: MonteCarlo;
  n_trials: number; trial_sharpe_sd_annual: number; rejected_lines: number;
};

export type BulkRow = {
  i: number; idea: number; params: Record<string, string | number | boolean>; ambiguous_bars: number;
  in_sample: Seven; dsr: number | null; survived: boolean;
};
export type BulkResult = {
  run_id: string; is_end: string; combinations: number; prior_trials: number; n_trials: number; survivors: number;
  gates: { metric: string; op: ">=" | "<="; value: number }[]; gate_rule: "all" | "any";
  ideas: { name: string | null; market: string; symbol: string; timeframe: string; template: string; combinations: number; trial_sharpe_sd_annual: number | null }[];
  /** In sample only: a bulk run never reads the held back days. */
  validation: ({ idea: number; name: string; survivors: number; skipped?: string; series?: string } & Partial<Pick<ValidateResult, "in_sample" | "deflated_sharpe" | "pbo" | "walk_forward">>)[];
  rows_total: number; offset: number; rows: BulkRow[];
};

/** A finished bulk run's result, or null while it is still running (the engine answers 404). */
/** The result of an idea run on GitHub Actions, or null while it has not finished. */
async function ideaRunResult(id: string): Promise<IdeaRunResult | null> {
  const res = await fetch(`${ENGINE}/idea_runs/result/${encodeURIComponent(id)}`, {
    headers: process.env.ENGINE_TOKEN ? { authorization: `Bearer ${process.env.ENGINE_TOKEN}` } : {},
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The engine could not read the run (HTTP ${res.status}).`);
  return (await res.json()) as IdeaRunResult;
}

export type OptionPart = {
  first?: string; last?: string; sessions: number; read?: false;
  metrics: Record<"total_trades" | "win_rate" | "profit_factor" | "sharpe" | "return_pct" | "max_drawdown_pct" | "trades_per_day", number | null> & { net_pnl?: number; profit_factor_infinite?: boolean } | null;
  exit_reasons?: Record<string, number>; skipped?: Record<string, number>; calls?: number; puts?: number; average_premium_paid?: number | null;
  trades?: Record<string, unknown>[];
};
export type IdeaRunResult = { jobs: ({ name: string | null; kind: string; ok: true; rule?: Record<string, unknown>; built_on: OptionPart; held_back: OptionPart | { read: false }; option_data?: Record<string, unknown> } | { name: string | null; kind: string; ok: false; error: string })[] };

async function bulkResult(id: string, offset: number, limit: number, only: "all" | "survivors"): Promise<BulkResult | null> {
  let res: Response;
  try {
    res = await fetch(`${ENGINE}/bulk/result/${encodeURIComponent(id)}?offset=${offset}&limit=${limit}&only=${only}`, {
      headers: process.env.ENGINE_TOKEN ? { authorization: `Bearer ${process.env.ENGINE_TOKEN}` } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new EngineError("The quant engine is not reachable. Check ENGINE_URL.");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new EngineError(`Engine error ${res.status}`);
  return res.json() as Promise<BulkResult>;
}

export type CheckRow = {
  name: string; value: number | null; op: string; limit: number | null; infinite?: boolean;
  status: "pass" | "fail" | "not_measured" | "no_limit";
};
export type CheckStep = {
  key: "backtest" | "lookahead" | "overfitting" | "walk_forward" | "stress" | "held_back";
  status: "pass" | "fail" | "not_run" | "not_measured" | "contaminated";
  checks: CheckRow[]; note: string | null; metrics?: ChecksMetrics; market?: MarketFit | null;
};
export type ChecksMetrics = {
  total_trades: number; win_rate: number | null; profit_factor: number | null; profit_factor_infinite?: boolean;
  sharpe: number | null; return_pct: number | null; max_drawdown_pct: number | null; trades_per_day: number | null; net_pnl: number;
};
export type ChecksResult = {
  combination: number; combinations: number; params: Record<string, unknown>;
  in_sample: { first: string; last: string; sessions: number }; held_back: { first: string; last: string; sessions: number };
  execution: Record<string, unknown>;
  report: {
    metrics: ChecksMetrics; market?: MarketFit | null; dsr: number | null; n_trials: number; prior_trials: number; pbo: number | null; pbo_note: string | null;
    regimes: { lookback_sessions: number; rows: Record<string, { total_trades: number; win_rate: number | null; profit_factor: number | null; profit_factor_infinite?: boolean; net_pnl: number }> } | null;
    /** These three are missing on runs stored before they were added. */
    /** null for AI written code, whose trades do not say which way they went. */
    shuffled_dates?: { runs: number; trades_average_pct: number; shuffled_average_pct: number; shuffles_as_good_pct: number } | null;
    without_best_days?: { days_removed: number; trading_days: number; net_pnl: number; net_pnl_without: number } | null;
    by_hour?: { hour: number; total_trades: number; net_pnl: number }[];
  };
  stress_multiple: number; steps: CheckStep[]; go_past?: CheckStep["key"][]; opened_held_back: boolean; fingerprint?: EngineFingerprint;
  /** Set on the run a final exam made: which days it used, and why they were fresh. */
  exam?: { source: "unseen" | "new_days" | "seen"; first: string; last: string; sessions: number; frozen?: string; different?: string[] };
  /** Steps 1 to 5 allow the final exam. */
  held_back_due?: boolean;
  /** In sample trades, for the charts. Runs stored before 22 Dec 2026 have none. */
  curve?: { exit_ts: string; pnl: number }[];
};

/** The final exam on one stretch of days: profit after costs, and how often luck alone does as well. */
export type ExamResult = {
  first: string; last: string; sessions: number; status: "pass" | "fail"; checks: CheckRow[]; note: string | null;
  metrics: ChecksMetrics; market: MarketFit | null; fingerprint?: EngineFingerprint;
  /** The trades made on the exam days. An engine deployed before 25 Dec 2026 sends none. */
  trades?: import("./examLists").ExamTrade[];
};
/** The names a stock exam may draw from, and the days they all have. */
export type StockPool = { stocks: string[]; ranked: number; ranked_from: string; ranked_to: string; first: string; last: string };
/** A finished stock exam. The daily result is the average of the group. */
export type StockExamResult = ExamResult & { kind: "stock_exam"; rows: { symbol: string; trades: number; days: number; return_pct: number; note: string | null }[] };
/** Trading days in a span. `from` and `until` are the instants its bars start and end, `start` is where to read from so all of it fits. */
export type SpanDays = { first: string | null; last: string | null; sessions: number; from?: string; until?: string | null; start?: string | null; days?: string[] };

/** How much data a series has and where it is split, from dates and bar counts alone. */
export type DataWindow = {
  available: { first: string; last: string; sessions: number; bars: number };
  start: string; end: string | null; is_end: string; hold_from: string; in_sample_end: string;
  in_sample: { first: string; last: string; sessions: number }; held_back: { first: string; last: string; sessions: number };
  bars: number; first_price: number; lowest_price: number;
};

export type Count = { k: number; n: number; p: number | null; low: number | null; high: number | null };
export type LevelRow = {
  key: string; name: string; price: number; away: number;
  days: number; touches: number; held: number; resolved: number;
  rate: number | null; low: number | null; high: number | null; random: number | null; p: number | null;
  verdict: "better" | "chance" | "few";
};
export type RangeRow = { q: number; label: string; width: number; high: number; low: number; up: number; down: number; checked: { inside: number; of: number } | null };
export type RangeSpan = { n: number; first: string; last: string; rows: RangeRow[]; largest: { width: number; from: string } };
export type Reach = {
  side: "above" | "below"; chance: number; price: number; move: number; multiple: number;
  reached: number; of: number; low: number | null; high: number | null; held: boolean | null;
};
export type Momentum = { name: string; k: number; n: number; p: number | null; low: number | null; high: number | null; gain_bps: number | null; luck: number; better: boolean };
export type GapRow = { name: string; from: number; to: number | null; n: number; carried: number; filled: number };
/** The engine version and a fingerprint of what a reading was worked out from. */
export type Made = { engine: string; inputs: string };

export type Morning = {
  made?: Made;
  date: string; open: number; data_to: string; stale: boolean; last_close: number; gap: number; vix: number;
  sd: number; sd_points: number; fitted_to: string; counted_from: string; locked_from?: string | null;
  levels: { sd: number; price: number; reached: number; of: number }[];
  closes: { sd: number; inside: number; of: number }[];
  size: { label: "calm" | "normal" | "wild"; days: number; range: number; over_1_percent: number };
  touch?: TouchRow[]; touch_error?: string;
};
/** `up` and `down` of `of` past days went `k` expected moves (a log move of `move` today) from `at` within `horizon`. */
export type TouchRow = { horizon: "within 60 minutes" | "by 15:30"; at: string; k: number; move: number; up: number; down: number; of: number };
export type Intraday = {
  made?: Made;
  date: string; as_at: string; final: boolean; open: number; price: number; data_to: string; stale: boolean;
  fitted_to: string; counted_from: string; locked_from?: string | null;
  label: "calmer" | "usual" | "hotter"; reading: number; followed: { days: number; moved: number };
  sd: number; sd_points: number;
  levels: Morning["levels"]; closes: Morning["closes"];
};
export type Chance = "70" | "80" | "90";
export type BlockRange = { low: number; high: number; points: number };
/** "stays": price stayed inside for the whole block. "ends": it was inside when the block ended. */
export type BlockRanges = Record<"ends" | "stays", Record<Chance, BlockRange>>;
export type BlockRecord = Record<"ends" | "stays", Record<Chance, { blocks: number; ended_inside: number; stayed_inside: number; points: number }>>;
export type Block = {
  from: string; to: string; price: number; done: boolean; ranges: BlockRanges;
  seen: { high: number; low: number; close: number } | null;
};
export type Blocks15 = {
  made?: Made;
  symbol: string; date: string; as_at: string; final: boolean; price: number; data_to: string; stale: boolean;
  fitted_to: string; counted_from: string | null; locked_from?: string | null;
  blocks: Block[]; record: BlockRecord; opening: BlockRecord;
};
export type VixPart = {
  name: string; days: number; from_vix: number | null; to_vix: number | null; vix: number | null; realised: number | null;
  higher: number; inside: number;
};
export type VixRealised = {
  horizon: number; from: string; to: string; separate: number; skipped: number;
  gap: number; gap_low: number | null; gap_high: number | null;
  all: VixPart; levels: VixPart[];
  worst: { date: string; vix: number; realised: number };
  series: { dates: string[]; vix: number[]; realised: number[] };
};
export type Outlook = {
  forecast: {
    model: string; move: number; annual: number; usual: number; rank: number; rank_of: number; scored: number; error: number;
    against: { name: string; error: number; p: number; beaten: boolean }[];
  };
  reach: { days: number; rows: Reach[] };
  implied: { vix: number; move: number; inside: number; of: number } | null;
  window: {
    sessions: number; name: string; from: string; to: string; high: number; low: number; change: number; change_rank: number;
    width: number; width_rank: number; vol: number; vol_rank: number; runs: number; close_at: number; straightness: number | null;
  };
  momentum: Momentum[]; gaps: GapRow[];
  first: string; last: string; sessions: number; left_out: number; days: number; close: number; by_volume: boolean; bar_minutes: number;
  bars: { at: number; open: number; high: number; low: number; close: number }[];
  levels: LevelRow[]; barrier_share: number; kinds_tested: number;
  ranges: { day: RangeSpan; week: RangeSpan; vol_next: number; vol_usual: number };
  probabilities: { day: { name: string; all: Count; like: Count }[]; week: { name: string; all: Count }[]; close_at: "bottom" | "middle" | "top" };
};
export type TradeMonteCarlo = {
  trades: number; runs: number; at: number[]; actual: { return_pct: number; drawdown_pct: number; equity: number[] };
  methods: {
    key: string; name: string; return_pct: Record<"p5" | "p50" | "p95", number>; drawdown_pct: Record<"p50" | "p95" | "p99", number>;
    chance_of_loss: number; bands: Record<"p5" | "p50" | "p95", number[]>;
  }[];
};

/** How far NSE's end of day files are stored. Days and dates only. */
export interface NseStored {
  datasets: Record<string, { days: number; first: string | null; last: string | null; bad: number }>;
  as_of: string;
}

/** One minute of an India session. `recent` minutes are finished sessions the stored data may lack. */
type Minute = { at: number; open: number; high: number; low: number; close: number; volume?: number };
type NiftyRecent = { nifty: Minute[]; vix: Minute[] };

export const engine = {
  /** The research chat agent (engine/qa_agent.py). The keys are the free model keys of this app. */
  agentAsk: (b: { messages: { role: "user" | "assistant"; content: string }[]; keys: Record<string, string>; rules: string[]; held: import("./research/held").Held[] }) =>
    post<{ ok: boolean; text?: string; error?: string; steps?: import("./agent/types").AgentStep[]; provider?: string | null; read?: import("./research/chatSeen").ChatRead[] }>("/agent/ask", b),
  sessionProfile: (b: { market: string; symbol: string; before: string; recent?: Minute[] }) => post<import("./live/session").Profile>("/options/session-profile", b),
  factors: (b: { csv: string; cost: number }) => post<Factors>("/charts/factors", b),
  optionsAnalyze: (b: { now: string; rate: number; slices: Slice[]; heston: boolean; start?: HestonParams; fit?: string[]; prev_at?: string }) =>
    post<Analysis>("/options/analyze", b),
  optionsDay: (b: DayInput & { rate: number }) => post<Pick<Day, "day" | "rows">>("/options/day", b),
  optionsForecast: (b: ForecastRequest) => post<Forecast>("/options/forecast", b),
  performanceChart: (b: unknown) => post<PerformanceChart>("/charts/performance", b),
  regimeChart: (b: unknown) => post<RegimeChart>("/charts/regime", b),
  ivChart: (b: unknown) => post<Surface>("/charts/iv", b),
  depthChart: (b: unknown) => post<Depth>("/charts/depth", b),
  compare: (b: unknown) => post<Comparison>("/desk/compare", b),
  monitor: (b: { trades_csv: string; forward_csv?: string; cutoff?: string }) => post<Monitor>("/desk/monitor", b),
  allocate: (b: { lists: { trades_csv: string; weight: number }[]; cutoff: string; budget: number; days_per_year: number }) =>
    post<Allocation>("/desk/allocate", b),
  bulkResult,
  ideaRunResult,
  templates: () => get<{ templates: Record<string, { doc: string; params: Record<string, string> }> }>("/backtest/templates"),
  validate: (b: unknown) => post<ValidateResult>("/research/validate", b),
  checks: (b: unknown) => post<ChecksResult>("/research/checks", b),
  codeChecks: (b: unknown) => post<ChecksResult>("/research/code-checks", b),
  window: (b: unknown) => post<DataWindow>("/research/window", b),
  days: (b: unknown) => post<{ last: string | null; spans: SpanDays[] }>("/research/days", b),
  exam: (b: unknown) => post<ExamResult>("/research/exam", b),
  codeExam: (b: unknown) => post<ExamResult>("/research/code-exam", b),
  stockPool: () => get<StockPool>("/research/stock-pool"),
  storeStockExam: (id: string, b: unknown) => post<{ stored: true }>(`/research/stock-exam/${encodeURIComponent(id)}`, b),
  ml: (b: unknown) => post<MlResult>("/research/ml", b),
  timeProfile: (b: unknown) => post<TimeProfileResult>("/research/time-profile", b),
  windowStudy: (b: import("./research/windowStudy").StudyRequest & { held: import("./research/held").Held[] }) => post<import("./research/windowStudy").StudyResult>("/study/windows", b),
  events: (b: unknown) => post<EventStudy>("/research/events", b),
  score: (b: unknown) => post<ScoreResult>("/research/score", b),
  backtest: (b: BacktestRequest) => post<BacktestResult>("/backtest/run", b),
  deepStats: (b: BacktestRequest & { is_end?: string }) => post<DeepStatsResult>("/research/deep-stats", b),
  seriesStats: (b: unknown) => post<SeriesStatsResult>("/research/series-stats", b),
  relationship: (b: unknown) => post<RelationshipResult>("/research/relationship", b),
  codeCheck: (b: { code: string }) => post<CodeCheckResult>("/code/check", b),
  codeGrid: (b: unknown) => post<BacktestResult | ValidateResult>("/research/code-grid", b),
  parseTrades: (b: { trades_csv: string }) =>
    post<{ trades: ParsedTrade[]; rejected_lines: number; rejected_examples: string[] }>("/trades/parse", b),
  lakeCoverage: () => get<{ series: LakeSeries[] }>("/lake/coverage"),
  outlook: (b: { market: string; symbol: string; before: string; days: number; recent?: Minute[]; recent_vix?: Minute[] }) => post<Outlook>("/markets/outlook", b),
  vixRealised: (b: { market: string; symbol: string; before: string; horizon: number }) => post<VixRealised>("/markets/vix", b),
  morning: (b: { today: string; frozen_before: string; open: number; recent?: NiftyRecent }) => post<Morning>("/markets/morning", b),
  intraday: (b: { today: string; frozen_before: string; bars: Minute[]; recent?: NiftyRecent }) =>
    post<Intraday>("/markets/intraday", b),
  blocks15: (b: { symbol: string; today: string; frozen_before: string; bars: Minute[]; recent?: NiftyRecent }) =>
    post<Blocks15>("/markets/blocks15", b),
  garch: (b: { market: string; symbol: string; before: string; ahead: number; recent?: Minute[] }) => post<import("./live/garch").GarchView>("/markets/garch", b),
  tradeMonteCarlo: (b: { pnl: number[]; capital: number }) => post<TradeMonteCarlo>("/research/trade-monte-carlo", b),
  /** Kept for a minute, so opening the Data page does not list the whole bucket each time. */
  lakeHoldings: () => get<Holdings>("/lake/holdings", 60),
  lakeNse: () => get<NseStored>("/lake/nse", 60),
  lakeOptionExpiry: (b: { market: string; underlying: string; expiry: string }) => post<ExpiryStrikes>("/lake/option-expiry", b),
  lakeBars: (b: { market: string; symbol: string; timeframe: string; start?: string; end?: string; limit: number; resample_minutes?: number; hours?: string }) =>
    post<BarsResult>("/lake/bars", b),
  lakeIngest: (b: { market: string; symbol: string; timeframe: string; tz: string; session_cutover?: string; csv: string }) =>
    post<{ rows_by_year: Record<string, number>; rows_in: number }>("/lake/ingest", b),
  lakeIngestObject: (b: { key: string; market: string; symbol: string; timeframe: string; tz: string; session_cutover?: string }) =>
    post<{ rows_by_year: Record<string, number>; rows_in: number }>("/lake/ingest-object", b),
  metrics: (b: { trades_csv: string; capital: number; days_per_year: 252 | 365; n_trials: number; trial_sharpe_sd_annual: number }) =>
    post<EngineMetrics>("/metrics", b),
  funded: (b: unknown) => post<{ runs: FundedRun[]; rejected_lines: Record<string, number> }>("/funded/simulate", b),
  today: (b: unknown) => post<TodayResult>("/funded/today", b),
  pbo: (b: { returns: number[][]; n_blocks: number }) => post<PboResult>("/validate/pbo", b),
  realityCheck: (b: { returns: number[][]; n_boot: number; mean_block: number; periods_per_year: number }) =>
    post<RealityCheck>("/validate/reality-check", b),
  walkForward: (b: { folds: { is_return: number; is_days: number; oos_return: number; oos_days: number }[] }) =>
    post<{ wfe: number | null; mean_is_annual: number; mean_oos_annual: number; oos_positive_folds: number; folds: number }>("/validate/walk-forward", b),
  costStress: (b: { trades_csv: string; capital: number; extra_costs: number[]; days_per_year: 252 | 365 }) =>
    post<{ rows: (Partial<EngineMetrics> & { extra_cost_per_trade: number })[] }>("/validate/cost-stress", b),
};
