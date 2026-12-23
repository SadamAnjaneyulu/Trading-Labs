/**
 * The research tool set, defined once and shared by the in app agent, the REST API (/api/v1) and the
 * MCP server (/api/mcp). This file holds only names, descriptions and input schemas, so it has no
 * server dependencies and can be unit tested. The handlers are in tools.ts.
 */
import { order, provider, settings, symbol } from "@/lib/paper";
import { MARKETS, STAGE_IDS } from "@/lib/constants";
import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const scalar = z.union([z.number().finite(), z.string().max(40), z.boolean()]);

export const executionSchema = z
  .object({
    point_value: z.number().positive().describe("Account currency per 1.0 point per contract (MNQ 2, MES 5, MGC 10)"),
    contracts: z.number().positive(),
    cost_per_contract: z.number().min(0).describe("Round trip commission and fees per contract, account currency"),
    slippage_points: z.number().min(0).describe("Slippage per market fill, in points"),
    intrabar: z.enum(["stop_first", "target_first", "skip"]).describe("When one bar touches both stop and target"),
    capital: z.number().positive().describe("Starting capital for returns, Sharpe and drawdown"),
    days_per_year: z.union([z.literal(252), z.literal(365)]).optional().describe("252 for exchange calendars (default), 365 for crypto"),
    fee_pct: z.number().min(0).max(5).optional().describe("Exchange fee, % of value per fill. Left out on binance markets, the published taker fee is used"),
  })
  .describe("Execution settings. Every one changes the result: never fill one in that the user did not give.");

const series = {
  market: z.string().min(1).max(64).describe("Lake market key, for example cme or nse. binance (spot) and binance-perp are read from Binance on demand"),
  symbol: z.string().min(1).max(64).describe("Lake symbol key, for example MNQ, NIFTY or BTCUSDT"),
  timeframe: z.string().min(1).max(16).describe("Stored bar timeframe, for example 1m or 5m"),
  start: z.string().max(40).optional().describe("ISO date or datetime, optional"),
  end: z.string().max(40).optional().describe("ISO date or datetime, optional"),
  resample_minutes: z.number().int().min(1).max(1440).optional().describe("Aggregate bars to N minutes inside each session"),
  hours: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00) [A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/, "Use HH:MM-HH:MM and a time zone, for example 09:15-15:30 Asia/Kolkata")
    .optional()
    .describe("Keep only bars that open inside these exchange hours, applied before resampling, for example 09:15-15:30 Asia/Kolkata. NSE and BSE series store pre-open and post-close rows too"),
};

const template = z.enum(["opening_range_breakout", "gap", "ma_cross", "rsi_reversion", "time_slot"]);
const params = z
  .record(z.string(), z.union([scalar, z.array(scalar).max(500)]))
  .describe("Template parameters. A list makes a grid; every combination is run and reported. Up to 500 combinations.");

const isEnd = day.describe(
  "Last session of the in sample window (inclusive). Everything after it is the out of sample window. The user decides this split.",
);
const extraCosts = z
  .array(z.number().min(0))
  .max(10)
  .describe("Extra cost per trade in account currency, each level reported separately (cost stress)");
const mcRuns = z.number().int().min(0).max(5000).describe("Monte Carlo runs: trade order reshuffle and bootstrap of the in sample trades. 0 skips it");

const codeName = z.string().min(1).max(80).regex(/^[A-Za-z0-9 _.-]+$/, "Letters, digits, spaces, _ . -");
const codeRef = {
  code_name: codeName.optional().describe("Name of code saved with save_strategy_code, used in place of code"),
  code_version: z.number().int().min(1).optional().describe("Version of code_name; the newest when left out"),
  check_id: z.string().min(1).max(40).optional().describe("Run id of an earlier check_strategy_code: uses exactly the code it checked, in place of code"),
};

const walkForward = z
  .object({
    folds: z.number().int().min(2).max(20),
    mode: z.enum(["rolling", "anchored"]),
    select_by: z.enum(["sharpe", "profit_factor", "return_pct", "win_rate"]).describe("Rule that picks the combination on each training chunk"),
  })
  .describe("Walk forward inside the in sample window. Leave out to skip.");

export const backtestSchema = z.object({ ...series, template, params, execution: executionSchema });

/** One idea, tested end to end. Only what the user said is needed; the desk works out the dates, the split and the costs. */
export const ideaSchema = z.object({
  market: series.market,
  symbol: series.symbol,
  timeframe: z.string().min(1).max(16).describe("Bar size of the idea, for example 5m, 15m or 1h. Built from smaller stored bars when needed"),
  template: template.optional(),
  params: z.record(z.string(), z.union([scalar, z.array(scalar).max(500)])).optional().describe("One value for each parameter of the template or of the code's PARAMS"),
  code: z.string().min(20).max(20_000).optional().describe("Python for a rule no template has. PARAMS = {...} and strategy(bars, ex)"),
  code_name: codeName.optional().describe("Code saved with save_strategy_code, in place of code"),
  entry: z.string().max(400).optional().describe("When a trade opens: user's words, picked option or named setup"),
  exit: z.string().max(400).optional().describe("When it closes. Left out if they did not say"),
  overnight: z.boolean().optional().describe("false when every trade closes the same day. Sets share charges in India"),
  start: z.string().max(40).optional().describe("Only a date the user gave"),
  end: z.string().max(40).optional().describe("Only a date the user gave"),
  is_end: day.optional().describe("Only a split the user gave: last in sample day"),
  hours: series.hours,
  execution: executionSchema.partial().optional().describe("Only settings the user gave"),
});

/** One frozen version through the honesty pack. Reads only the sessions up to is_end. */
export const honestySchema = z.object({
  ...series,
  template,
  params: z.record(z.string(), scalar).describe("One value for each parameter: one version, not a grid"),
  execution: executionSchema,
  is_end: isEnd.describe("Last in sample session. Nothing after it is read, so the held back days stay unseen"),
  confirm_start: day.describe("First session of the confirmation era inside the in sample days. The user decides this split; never guess it"),
  runs: z.number().int().min(20).max(2000).optional().describe("Runs of the random rule, 200 when left out"),
  seed: z.number().int().min(0).optional().describe("Seed of the random rule, 0 when left out"),
  alpha: z.number().gt(0).lt(1).optional().describe("One sided level for beating the random rule in the confirmation era, 0.05 when left out"),
});

export const expiryAuditSchema = z.object({
  index: z.enum(["NIFTY", "SENSEX"]).optional().describe("Index, or give symbol"),
  symbol: z.string().max(64).optional().describe("A NIFTY or SENSEX symbol, in place of index"),
  start: day,
  end: day,
  weekday: z.enum(["monday", "tuesday", "wednesday", "thursday", "friday"]).optional()
    .describe("The weekday a study treats as expiry day, if it uses one. Refused when that weekday is not the expiry day in every era of the span"),
  market: z.string().max(64).optional().describe("With timeframe: lake series whose sessions place the real expiry dates (moved for holidays)"),
  timeframe: z.string().max(16).optional(),
});

export const validateSchema = z.object({export const validateSchema = z.object({
  ...series,
  template,
  params,
  execution: executionSchema,
  is_end: isEnd,
  walk_forward: walkForward.optional(),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
  regime_lookback: z.number().int().min(5).max(250).optional().describe("Sessions of history for volatility and trend regime labels. Leave out to skip."),
  count_prior_trials: z
    .boolean()
    .optional()
    .describe("Earlier combinations on this series always count in the deflated Sharpe; false works in the app only"),
});

export const timeProfileSchema = z.object({
  ...series,
  tz: z.string().min(1).max(64).describe("IANA time zone for the clock, for example America/Chicago or Asia/Kolkata (see list_instruments)"),
  group: z.enum(["time_of_day", "weekday"]),
  bucket_minutes: z.number().int().min(1).max(1440).describe("Bucket width for time_of_day, for example 5"),
  return_kind: z
    .enum(["bar", "close_to_close"])
    .describe("bar: ln(close/open) of each bar, gaps left out. close_to_close: from the previous bar's close, so the first bar carries the overnight gap"),
  is_end: isEnd.optional(),
  fdr_alpha: z.number().gt(0).lt(1).describe("False discovery rate for flagging buckets (Benjamini Hochberg), for example 0.05"),
});

export const conditionSchema = z.object({
  market: series.market,
  symbol: series.symbol,
  timeframe: z.string().min(1).max(16).describe("Bar size, for example 5m, 15m or 1d. Built from smaller stored bars when needed"),
  start: day.optional().describe("First day, only when the user gave one"),
  condition: z.string().min(3).max(400).describe("The condition in the user's words"),
  code: z.string().min(20).max(20_000).describe("Python: condition(bars) returns True or False for every bar"),
  horizons: z.array(z.number().int().min(1).max(500)).min(1).max(6).optional().describe("Bars ahead to measure, only when the user named them"),
});

export const orderBookSchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9]{2,30}$/, "Capitals, for example BTCUSDT").describe("Binance USD-M perpetual, for example BTCUSDT"),
  start: day.describe("First day (UTC), 2023-01-01 at the earliest"),
  end: day.describe("Last day, included. Yesterday (UTC) at the latest. At most 120 days in one call"),
});

export const pythonSchema = z.object({
  ...series,
  code: z.string().min(20).max(20_000).optional().describe("Python defining strategy(bars, ex) that returns a list of {exit_time, pnl}. Declare tunable values as PARAMS = {...} and read them from ex['params']. Leave out when code_name is given"),
  ...codeRef,
  execution: executionSchema,
  n_trials: z.number().int().min(1).max(1_000_000).describe("How many variants of this idea have been tried so far, this one included. Drives the deflated Sharpe of a run without PARAMS; a grid uses its own combination count."),
  params: z
    .record(z.string(), z.union([scalar, z.array(scalar).max(200)]))
    .optional()
    .describe("Required when the code declares PARAMS, and must name exactly those keys. A list makes a grid (up to 200 combinations); every combination is run and reported."),
  is_end: isEnd.optional(),
  walk_forward: walkForward.optional().describe("Grids with is_end only: walk forward inside the in sample window."),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
  regime_lookback: z.number().int().min(5).max(250).optional().describe("Grids with is_end only: sessions of history for volatility and trend regimes."),
  count_prior_trials: z
    .boolean()
    .optional()
    .describe("Earlier combinations on this series always count in the deflated Sharpe; false works in the app only"),
});

export const oosLockSchema = z.object({
  market: series.market,
  symbol: series.symbol,
  timeframe: series.timeframe,
  oos_start: day.describe("First session of the locked out of sample window. The user decides this date."),
  reason: z.string().min(10).max(500).optional().describe("Required to move an existing lock: why. The old window is then reported as contaminated"),
});

export const codeCheckSchema = z.object({
  ...series,
  code: z.string().min(20).max(20_000).optional().describe("The exact Python you will pass to run_python_strategy. Any change to the code needs a new check. Leave out when code_name is given"),
  ...codeRef,
  execution: executionSchema,
  params: z
    .record(z.string(), z.union([scalar, z.array(scalar).max(200)]))
    .optional()
    .describe("The params grid you plan to run. The first and last combinations are checked as well as the PARAMS defaults"),
  lookahead_cuts: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("How many cut points the look ahead test uses, evenly spaced through the window's sessions. 2 when left out"),
});

export const JOB_TOOLS = ["run_backtest", "validate_strategy", "time_of_day_profile", "check_strategy_code", "run_python_strategy", "train_ml_model", "rerun_research_run", "run_checks", "test_idea", "study_condition"] as const;
export const jobIdSchema = z.object({ id: z.string().min(1).max(40).describe("Job id from submit_job") });

export const rerunSchema = z.object({ id: z.string().min(1).max(40).describe("Research run id from list_research_runs") });

const FEATURES = [
  "ret_1", "ret_3", "ret_6", "ret_12", "ret_24", "vol_12", "vol_48", "range_1", "range_12", "dist_sma_20", "dist_sma_50",
  "rsi_14", "close_location", "bars_into_session", "session_gap", "session_return",
] as const;

export const mlSchema = z.object({
  ...series,
  mode: z.enum(["signal", "filter"]).describe("signal: the model trades on its own. filter: the model decides which of a template's entries to take"),
  model: z.enum(["linear", "logistic", "boosted_trees"]),
  model_params: z
    .record(z.string(), z.union([scalar, z.array(scalar).max(20)]))
    .describe(
      "linear: l2. logistic: l2, learning_rate, iterations (gradient descent). boosted_trees: trees, depth, learning_rate, min_leaf. " +
        "Signal mode also needs horizon_bars (label and holding period). A list makes a grid; every setting is refitted and reported.",
    ),
  features: z.array(z.enum(FEATURES)).min(1).max(16).describe("Inputs, all computed at the bar's close from past bars only"),
  thresholds: z
    .array(z.number().finite())
    .min(1)
    .max(20)
    .describe("Entry thresholds, each a combination. logistic and boosted_trees: probability 0.5 to below 1. linear: predicted return in bps (signal) or trade P&L in bps of capital (filter)"),
  direction: z.enum(["long", "short", "both"]).optional().describe("Signal mode only"),
  exits: z.record(z.string(), z.union([scalar, z.array(scalar).max(20)])).optional().describe("Signal mode only: stop_type (none|points|pct), stop_value, target_type (none|points|pct|r), target_value, intraday"),
  template: z.enum(["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"]).optional().describe("Filter mode only: the strategy whose entries the model filters"),
  template_params: z.record(z.string(), scalar).optional().describe("Filter mode only: one frozen setting of the template (no lists)"),
  execution: executionSchema,
  is_end: isEnd,
  folds: z.number().int().min(2).max(20).describe("Purged walk forward test folds inside the in sample window"),
  train_mode: z.enum(["rolling", "anchored"]).describe("anchored trains on all earlier data, rolling on the previous chunk only"),
  oos_mode: z.enum(["frozen", "refit"]).describe("frozen: one model trained on all in sample, applied to all out of sample. refit: keep retraining forward through out of sample, as live"),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
  regime_lookback: z.number().int().min(5).max(250).optional(),
});

export const bulkSchema = z.object({
  ideas: z
    .array(
      z.object({
        name: z.string().max(80).optional(),
        ...series,
        template,
        params: z.record(z.string(), z.union([scalar, z.array(scalar).max(200)])).describe("Template parameters; lists make a grid, up to 20,000 combinations per idea"),
        execution: executionSchema,
      }),
    )
    .min(1)
    .max(50)
    .describe("One entry per idea: a series, a template grid and its execution settings. Up to 50,000 combinations in all."),
  is_end: isEnd,
  gates: z
    .array(z.object({ metric: z.enum(["total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day"]), op: z.enum([">=", "<="]), value: z.number().finite() }))
    .max(10)
    .describe("Kill gates on the in sample metrics, exactly as the user states them. An empty list keeps every combination."),
  gate_rule: z.enum(["all", "any"]).describe("all: every gate must pass. any: one passing gate is enough"),
  max_minutes: z.number().min(1).max(2000).describe("Most GitHub runner minutes this run may use. The plan step refuses a run estimated above it"),
  validate: z
    .object({
      walk_forward: z.object({ folds: z.number().int().min(2).max(20), mode: z.enum(["rolling", "anchored"]), select_by: z.enum(["sharpe", "profit_factor", "return_pct", "win_rate"]) }).optional(),
      extra_costs: extraCosts.optional(),
      monte_carlo_runs: mcRuns.optional(),
      regime_lookback: z.number().int().min(5).max(250).optional(),
    })
    .optional()
    .describe("Optional checks for the survivors' validation"),
});

export const scoreSchema = z.object({
  trades_csv: z.string().min(5).max(2_000_000).describe("One date,pnl line per trade (pnl after costs). An ISO timestamp works as the date."),
  capital: z.number().positive(),
  days_per_year: z.union([z.literal(252), z.literal(365)]).optional(),
  n_trials: z.number().int().min(1).max(1_000_000).describe("Number of variants tried for this idea, this one included"),
  trial_sharpe_sd_annual: z.number().min(0).max(20).optional().describe("Spread of annual Sharpe across the tried variants (default 0.5)"),
  is_end: isEnd.optional(),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
});

const gate = z.number().finite().nullable().optional();
const prose = (max: number) => z.string().max(max).optional();
export const saveStrategySchema = z.object({
  id: z.string().max(40).optional().describe("Strategy to change, from list_strategies. Leave out to create one."),
  name: z.string().trim().min(1).max(120).optional().describe("Needed to create"),
  market: z.enum(MARKETS).optional().describe("Needed to create"),
  instrument: prose(200),
  timeframe: prose(40),
  stage: z.enum(STAGE_IDS).optional(),
  hypothesis: prose(4000),
  mechanism: prose(4000),
  rules: prose(8000),
  falsify: prose(4000),
  notes: prose(8000),
});

export type ToolSpec = { title: string; description: string; input: z.ZodObject; readOnly: boolean };

export const TOOL_SPECS = {
  list_market_data: {
    title: "List market data",
    description: "Bar series in the data lake: market, symbol, timeframe, bars, first and last date, plus the crypto markets read from Binance on demand. Call before any test. A large lake is grouped; use search for exact names.",
    input: z.object({
      search: z.string().max(80).optional().describe("Words the market, symbol or timeframe must contain, for example 'NIFTY FUT' or 'RELIANCE'"),
    }),
    readOnly: true,
  },
  list_instruments: {
    title: "List instruments",
    description: "The user's contract table: point value, lot size, tick size, exchange time zone, session cutover, and the user's saved execution settings (cost per contract, slippage points, contracts, capital, intrabar rule) where set. Published base costs are listed for instruments not saved yet: suggestions the user must confirm.",
    input: z.object({}),
    readOnly: true,
  },
  list_templates: {
    title: "List backtest templates",
    description: "Strategy templates the engine can run, with their rules and parameters.",
    input: z.object({}),
    readOnly: true,
  },
  test_idea: {
    title: "Test an idea from start to finish",
    description:
      "The first tool for any trading idea. Takes the instrument, the bar size and the rule, and does the rest: finds the data and its dates, holds back the newest 30% of the days " +
      "(the first idea fixes that split for every later idea on the instrument), fills in costs, slippage and capital from the saved instrument, published charges or plain defaults, and says where each came from. " +
      "Then runs the tests in order and stops at the first fail: backtest after costs, look ahead, overfitting, walk forward, costs doubled, held back days. Everything tried before on the instrument, " +
      "on any bar size, counts in the deflated Sharpe. Give a template with one value per parameter (the templates of run_backtest), or code: PARAMS = {...} and strategy(bars, ex) returning [{entry_time, exit_time, pnl}] (times are the ts of the bars filled on), otherwise as for " +
      "run_python_strategy. Code that looks ahead or leaves out a cost is refused. Give dates, a split or execution settings only when the user did.",
    input: ideaSchema,
    readOnly: false,
  },
  run_backtest: {
    title: "Run a backtest grid (discovery)",
    description:
      "Discovery stage. Runs a template on lake bars over a parameter grid and returns the seven desk metrics for every combination. " +
      "Templates: opening_range_breakout (range_bars, direction), gap (gap_pct, mode follow|fade, direction), ma_cross (fast, slow, direction), " +
      "rsi_reversion (period, lower, upper, exit_level, direction), time_slot (entry_time, tz, hold_bars, direction long|short). Every template also needs stop_type (none|points|pct|range), stop_value, " +
      "target_type (none|points|pct|r), target_value, intraday (true closes at session end). Entries fill at the next bar open. " +
      "For discovery, set end to the in sample end so the out of sample window stays unseen.",
    input: backtestSchema,
    readOnly: false,
  },
  validate_strategy: {
    title: "Validate a strategy (in and out of sample)",
    description:
      "Validation stage. Runs a template grid split at is_end and returns in sample and out of sample metrics for every combination, " +
      "the deflated Sharpe (trials = combinations), the probability of backtest overfitting (PBO) on the in sample returns, and optionally " +
      "walk forward inside the in sample window, cost stress, Monte Carlo and volatility and trend regimes. Each call is logged, and a repeat look " +
      "at an overlapping out of sample window is flagged as contaminated. Freeze the candidates on in sample evidence first; picking by out of sample numbers contaminates them. " +
      "On a locked instrument end must be before the lock: the held back days open only through test_idea or run_checks.",
    input: validateSchema,
    readOnly: false,
  },
  run_checks: {
    title: "Run the gated tests on a stored run",
    description:
      "Takes one version of a stored template backtest, validation or bulk run, or a stopped test_idea run, through the tests in order and stops at the first fail: backtest " +
      "(return above 0 and profit factor above 1), look ahead, overfitting (the user's gate limits), walk forward, costs and slippage doubled, " +
      "then the held back sessions after is_end. Reports every metric, deflated Sharpe, probability of overfitting and regimes. Held back " +
      "sessions are read only when every step before passes. For a clean held back test, backtest only up to a date first.",
    input: z.object({
      id: z.string().min(1).max(40).describe("Run id of the backtest, validation, bulk run or idea"),
      combination: z.number().int().min(1).optional().describe("Version in that run, from 1. Needed when it has several"),
      is_end: isEnd.optional().describe("Sessions after this date are held back. Left out: the run's is_end or last session"),
      go_past: z.array(z.enum(["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"])).max(6).optional()
        .describe("Only when the user asks to carry on after a fail: the failed steps to go past. Opening the held back days after a fail is the user's own button, not yours"),
    }),
    readOnly: false,
  },
  honesty_checks: {
    title: "Honesty pack on one frozen version",
    description:
      "Four checks on whether a result is real or an artifact of how it was measured, on the in sample days only (nothing after is_end is read). " +
      "(1) Fill stress: stops touched inside a bar filled at the next bar's open instead of the stop price, seven metrics both ways and the change in return and profit factor. " +
      "(2) Era split: the in sample days cut at confirm_start into development and confirmation, seven metrics and a t stat of trade P&L per era, against a random rule with the same trade count, sides and holding " +
      "times run many times through the same split; it passes only when both eras are positive and the confirmation era beats the random rule at alpha. " +
      "(3) Month by month P&L and win rate, share of positive months, longest losing run of months. (4) For NIFTY and SENSEX, the expiry eras the days cover and a warning when the expiry weekday changes. " +
      "Use it on candidates that came out of discovery, before run_checks opens the held back days.",
    input: honestySchema,
    readOnly: false,
  },
  expiry_audit: {
    title: "Expiry eras for NIFTY and SENSEX",
    description:
      "Which expiry eras a date span covers (weekly and monthly expiry weekday, from the NSE and BSE changes of 2023, 2025 and Sep 2025) and whether a weekday used as 'expiry day' keeps its meaning. " +
      "A study that calls a fixed weekday expiry day across eras with different weekdays is refused: split it by era or use the real expiry dates. With market and timeframe, also lists the real expiry sessions, moved to the session before when the day is missing.",
    input: expiryAuditSchema,
    readOnly: true,
  },
  time_of_day_profile: {
    title: "Time of day or weekday return profile",
    description:
      "Statistical study, not a strategy: mean log return per time bucket (for example every 5 minutes) or per weekday, one observation per session, " +
      "with t stats, hit rates, Benjamini Hochberg q values across buckets, and an out of sample sign check when is_end is given. " +
      "Use it for questions like 'is there a bias at certain 5 minute slots'.",
    input: timeProfileSchema,
    readOnly: true,
  },
  study_condition: {
    title: "What happened after a condition",
    description:
      "Edge research, not a strategy: no entry, exit or costs. Answers 'what does the price do after X'. Give code defining condition(bars), bars being a pandas DataFrame with ts (UTC), session_date, open, high, low, close, volume, " +
      "returning True or False for every bar from that bar and earlier ones only (it is tested for look ahead). Returns are measured from the next bar's open over several horizons and, within a day, to the close, against what normally follows " +
      "at the same time into the session. Runs on in sample days only, holding back the newest 30% as test_idea does. Every horizon counts as a try on the instrument, and p values are multiplied by all tries so far. " +
      "A lead is something to test with test_idea, never a strategy.",
    input: conditionSchema,
    readOnly: false,
  },
  order_book_study: {
    title: "Order book lean against the next move",
    description:
      "Statistical study on crypto perpetuals, not a strategy: does the lean of the order book, (bids - asks) / (bids + asks) within 0.2% to 5% of the price, " +
      "say anything about the return over the next 5, 15, 60 and 240 minutes? Sampled every 5 minutes from Binance's free depth history. Returns rank correlations, " +
      "t from non overlapping samples, both halves of the period, and mean returns by fifth of the lean, before any cost. This history has totals per band about every 30 seconds, " +
      "not single price levels; live level 2 data is on the Crypto order book page.",
    input: orderBookSchema,
    readOnly: true,
  },
  check_strategy_code: {
    title: "Check AI written strategy code before running it",
    description:
      "Required before run_python_strategy. Checks on the exact code: (1) static: syntax, strategy(bars, ex) defined, only numpy, pandas " +
      "and standard maths imports, no file, eval or interpreter access, and warnings for look ahead patterns such as shift(-1), centred windows, " +
      "backward fills and whole column statistics; (2) a smoke run in the sandbox on the given window; (3) a look ahead truncation test: the code " +
      "runs again on the same bars cut before evenly spaced sessions, and every trade that exits before the cut must be identical; (4) later bars inside a day are changed after some entries and exits, which must not move them, so every trade needs entry_time. Code with PARAMS " +
      "is checked with its PARAMS values, and with the first and last combinations of params when given. On a series with a locked out of sample window, end must be before the lock. Errors or any " +
      "truncation mismatch fail the check, and run_python_strategy refuses code without a passed check. Warnings do not block; mention them to the user. " +
      "Reports no performance numbers, so it does not count as an out of sample look.",
    input: codeCheckSchema,
    readOnly: false,
  },
  run_python_strategy: {
    title: "Run AI written Python strategy code",
    description:
      "For ideas no template can express. Runs Python strategy(bars, ex) in an isolated sandbox with no network (numpy and pandas only, 2 minute limit) " +
      "on lake bars. bars is a pandas DataFrame sorted by time with ts (UTC), session_date, open, high, low, close, volume; ex holds the execution " +
      "settings. Decide each trade only from bars before the entry bar, fill entries at the next bar open, apply slippage, costs and fee_pct (percent of value per fill) from ex and " +
      "follow ex['intrabar']. Return [{exit_time: ISO string, pnl: number after costs}]. The engine scores the trades, split at is_end when given. " +
      "Code that declares PARAMS runs once per combination of the params grid, with ex['params'] set to it: without is_end every combination gets the " +
      "seven desk metrics (like run_backtest); with is_end it gets the full validation (in and out of sample, deflated Sharpe with trials = combinations, " +
      "PBO, optional walk forward, cost stress, Monte Carlo, regimes). " +
      "The exact code must have passed check_strategy_code first. Results are marked AI written: the checks catch common look ahead, not every bug.",
    input: pythonSchema,
    readOnly: false,
  },
  train_ml_model: {
    title: "Train and test a simple ML model",
    description:
      "Linear regression, logistic regression (gradient descent) or gradient boosted trees on lake bars. mode signal: the model's prediction is the entry signal, " +
      "held horizon_bars. mode filter: the model learns which of a frozen template's trades win and skips the rest. Purged walk forward: every prediction " +
      "comes from a model that never saw its label. Returns per model setting the out of fold hit rate, information coefficient and feature weights, then " +
      "the seven metrics in and out of sample for every combination, deflated Sharpe counting every combination plus earlier ML runs on this series, and PBO. " +
      "Each call counts as an out of sample look. Ask the user for every setting; never fill one in.",
    input: mlSchema,
    readOnly: false,
  },
  start_bulk_backtest: {
    title: "Start a bulk backtest (thousands of combinations)",
    description:
      "Runs many ideas and large grids on GitHub Actions in parallel (free runner minutes), for searches too big for run_backtest. It reads in sample " +
      "bars only, with the same fills and costs as run_backtest. The user's kill gates then drop combinations on their in sample metrics, and only the survivors " +
      "get further in sample checks (deflated Sharpe counting every combination of the run, earlier bulk runs and other tests on its instruments, PBO and walk forward over every version of an idea with survivors, optional checks). " +
      "The days after is_end are never read here: run_checks opens them for one version the user picks. " +
      "Returns a run id at once; check it with get_bulk_backtest. Ask the user for every setting, gates and max_minutes included.",
    input: bulkSchema,
    readOnly: false,
  },
  get_bulk_backtest: {
    title: "Get a bulk backtest",
    description: "Status of a bulk run, and when finished its discovery rows (seven in sample metrics and deflated Sharpe per combination, paged) and the survivors' in sample checks. The number before each row is the combination run_checks takes.",
    input: z.object({ id: z.string().min(1).max(40), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional(), only: z.enum(["all", "survivors"]).optional() }),
    readOnly: true,
  },
  score_trades: {
    title: "Score a trade list",
    description:
      "Desk metrics for a trade list from any platform: the seven metrics, PSR and deflated Sharpe, split at is_end when given, with cost stress and Monte Carlo.",
    input: scoreSchema,
    readOnly: true,
  },
  list_strategies: {
    title: "List saved strategies",
    description: "The strategies in the user's registry: id, name, market, instrument, timeframe and stage.",
    input: z.object({ search: z.string().max(80).optional().describe("Words the name must contain") }),
    readOnly: true,
  },
  get_strategy: {
    title: "Read a saved strategy",
    description: "One strategy from the registry: its written idea and rules, the saved backtest, forward and validation numbers, and its latest ledger entries.",
    input: z.object({ id: z.string().min(1).max(40) }),
    readOnly: true,
  },
  save_strategy: {
    title: "Create or update a saved strategy",
    description:
      "Creates a strategy in the registry, or changes the one with the given id. Only the fields given are changed, and a given text field replaces the old text. " +
      "Performance numbers cannot be set here: they come from runs and imports. Change the stage only when the user asks.",
    input: saveStrategySchema,
    readOnly: false,
  },
  list_paper_books: {
    title: "List paper trading books",
    description: "The user's simulated paper books: strategy, feed, symbol, settings, version, open position, pending order and realised P&L, 15 books a page.",
    input: z.object({ offset: z.number().int().min(0).max(1000).optional() }),
    readOnly: true,
  },
  create_paper_book: {
    title: "Create a paper trading book",
    description: "A new simulated book on a saved strategy. No real orders are ever sent. Every setting decides the forward record, so each must come from the user.",
    input: z.object({ strategyId: z.string().max(40), provider, symbol, settings }),
    readOnly: false,
  },
  paper_order: {
    title: "Queue or cancel a paper order",
    description: "Queues a simulated order (it fills on the next quote) or cancels the pending one. No real orders. It writes to the forward record, so use it only when the user asks for that order. Give the version from list_paper_books.",
    input: z.object({ id: z.string().max(40), version: z.number().int().nonnegative(), command: z.discriminatedUnion("kind", [z.object({ kind: z.literal("order"), order }), z.object({ kind: z.literal("cancel") })]) }),
    readOnly: false,
  },
  get_gates: {
    title: "Read the gates and each strategy's verdict",
    description: "The user's promotion thresholds and whether each saved strategy passes, fails or lacks evidence.",
    input: z.object({}),
    readOnly: true,
  },
  set_gates: {
    title: "Change gate thresholds",
    description: "Changes only the thresholds given. Gates decide what counts as passing, so change them only to values the user gave. Only the user can loosen or turn off a gate.",
    input: z.object({ dsr: gate, pbo: gate, wfe: gate, null: gate, top5: gate }),
    readOnly: false,
  },
  list_rule_sets: {
    title: "List saved prop firm rule sets",
    description: "The prop firm rules the user saved on the Prop sim page.",
    input: z.object({}),
    readOnly: true,
  },
  run_funded_lab: {
    title: "Simulate a prop evaluation",
    description: "Monte Carlo of saved strategies' trade lists against a saved rule set: pass rate, breach rate and days to pass. Rules are never made up: the rule set must be saved.",
    input: z.object({
      rule_set: z.string().min(1).max(80).describe("Name from list_rule_sets"),
      lists: z.array(z.object({ strategy_id: z.string().max(40), contracts: z.number().positive().max(1000) })).min(1).max(10),
      n_sims: z.number().int().min(100).max(100_000).optional().describe("Default 20000"),
      seed: z.number().int().min(0).max(4294967295).optional().describe("Default 1"),
      block: z.number().int().min(1).max(60).optional().describe("Days per resampled block, default 1"),
      oos_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Use only trades from this date"),
    }),
    readOnly: false,
  },
  list_research_runs: {
    title: "List research runs",
    description: "The newest entries of the research ledger: every backtest, validation and profile run, with its id.",
    input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
    readOnly: true,
  },
  set_oos_lock: {
    title: "Lock a series' out of sample window",
    description:
      "Locks every session from oos_start on for one market, symbol and timeframe. Afterwards discovery runs (run_backtest, time profiles, " +
      "code runs and validations) must end before the lock. Only test_idea and run_checks open the locked days, after their earlier steps pass. " +
      "Only the user sets or moves a lock: never call this unless the user gave the date. Moving a lock needs a reason and marks the old window contaminated; a later date is refused.",
    input: oosLockSchema,
    readOnly: false,
  },
  save_strategy_code: {
    title: "Save strategy code by name",
    description: "Stores AI written strategy code under a name as a new version and runs the static code check on it. check_strategy_code and run_python_strategy then take code_name instead of the code.",
    input: z.object({ name: codeName, code: z.string().min(20).max(20_000) }),
    readOnly: false,
  },
  read_strategy_code: {
    title: "Read saved strategy code",
    description: "The code saved under a name (the newest version, or the one asked for) and the list of its versions.",
    input: z.object({ name: codeName, version: z.number().int().min(1).optional() }),
    readOnly: true,
  },
  edit_strategy_code: {
    title: "Edit saved strategy code",
    description: "Replaces one snippet of the newest version of saved code and saves the result as a new version, then runs the static code check. old_string must appear exactly once.",
    input: z.object({ name: codeName, old_string: z.string().min(1).max(20_000), new_string: z.string().max(20_000) }),
    readOnly: false,
  },
  get_run_trades: {
    title: "List one combination's trades",
    description:
      "The trades of one combination of a template backtest, validation or idea test from the ledger, recomputed from its stored request: entry and exit, side, exit reason, P&L, MAE and MFE, paged, " +
      "with streaks, time held, exit reasons and results per year, and the deeper statistics: Sortino, skew and excess kurtosis of days and trades, Kelly (win/loss and continuous), beta and correlation to the instrument. The seven desk metrics stay the headline. For a validation or idea test only in sample trades are listed, so the out of sample window stays unseen.",
    input: z.object({
      id: z.string().min(1).max(40), combination: z.number().int().min(1).describe("Row number of the combination in the run, from 1"),
      offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional(),
    }),
    readOnly: true,
  },
  series_stats: {
    title: "Random walk and mean reversion tests on a market",
    description:
      "Tests on log prices of one series, before any strategy: Hurst exponent (0.5 random walk, below mean reverting, above trending), " +
      "Lo and MacKinlay variance ratios with robust z and p values, and the half life of mean reversion with its Dickey Fuller t statistic " +
      "(not read from the normal table). Respects the out of sample lock. level, max_lag and vr_lags change the result: take them from the user.",
    input: z.object({
      ...series,
      level: z.enum(["bars", "sessions"]).describe("bars: every bar's close, overnight gaps included; sessions: each session's last close"),
      max_lag: z.number().int().min(3).max(500).describe("Largest lag for the Hurst fit, in bars or sessions"),
      vr_lags: z.array(z.number().int().min(2).max(500)).min(1).max(8).describe("Lags q for the variance ratio, for example [2, 4, 8, 16]"),
    }),
    readOnly: true,
  },
  get_example_code: {
    title: "Example strategy code",
    description: "Worked run_python_strategy code that follows the code contract and passes the code check: with no name, the list; with a name, the code to copy and change. Examples are templates, not tested edges.",
    input: z.object({ name: z.string().max(80).optional() }),
    readOnly: true,
  },
  estimate_run: {
    title: "Estimate a run before starting it",
    description: "For run_backtest, validate_strategy or run_python_strategy arguments: combinations, bars in the window, whether it fits the engine and sandbox limits, and the expected time from your earlier runs. Runs nothing.",
    input: z.object({ tool: z.enum(["run_backtest", "validate_strategy", "run_python_strategy"]), args: z.record(z.string(), z.unknown()) }),
    readOnly: true,
  },
  submit_job: {
    title: "Queue a long research call",
    description:
      "Queues one call of a heavy tool (test_idea, run_backtest, validate_strategy, time_of_day_profile, check_strategy_code, run_python_strategy, train_ml_model, " +
      "rerun_research_run) with exactly the arguments that tool takes, and returns a job id at once. The same checks, ledger entry and out of sample " +
      "counting apply as when the tool is called directly. A queued job waits for a free engine slot instead of being refused. Read it with get_job, " +
      "waiting about a minute between reads. Each job still has the 300 second limit of one run.",
    input: z.object({ tool: z.enum(JOB_TOOLS), args: z.record(z.string(), z.unknown()).describe("The arguments of that tool") }),
    readOnly: false,
  },
  get_job: {
    title: "Read a queued job",
    description: "Status of a job (queued, running, done, failed, cancelled), and when done its full answer and research run id. Reading a job also moves the queue on.",
    input: jobIdSchema,
    readOnly: true,
  },
  cancel_job: {
    title: "Cancel a queued job",
    description: "Cancels a job that has not started. A running job finishes.",
    input: jobIdSchema,
    readOnly: false,
  },
  rerun_research_run: {
    title: "Rerun a research run and check it reproduces",
    description:
      "Runs a ledger entry again with its stored request and compares the result hash with the original. Reports whether the data, " +
      "the engine build, the web build and the result are the same, and the paths of any numbers that moved, never the numbers. " +
      "Out of sample numbers are not shown, so a rerun does not count as an out of sample look. Works for runs saved after reruns were recorded.",
    input: rerunSchema,
    readOnly: false,
  },
  get_research_run: {
    title: "Get a research run",
    description: "One research ledger entry by id: the grid, the dataset and its result rows, paged with offset and limit.",
    input: z.object({ id: z.string().min(1).max(40), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional() }),
    readOnly: true,
  },
} satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof TOOL_SPECS;
export const TOOL_NAMES = Object.keys(TOOL_SPECS) as ToolName[];
export const isToolName = (n: string): n is ToolName => Object.hasOwn(TOOL_SPECS, n);

/** JSON Schema of a tool's input, as MCP clients and OpenAI style tool calls expect it. */
export function toolJsonSchema(name: ToolName): Record<string, unknown> {
  const s = z.toJSONSchema(TOOL_SPECS[name].input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

/** Rules every AI that drives the lab must follow. Sent as MCP server instructions and in the agent's prompt. */
export const RESEARCH_RULES = `Trading Labs research rules:
- When writing strategy code, start from get_example_code and save code you reuse with save_strategy_code.
- For 'what happens after or when something', use study_condition: it needs no entry or exit.
- For a trading idea, start with test_idea. It works out the data, the split, costs and capital itself, so do not ask the user for them. Say which values it filled in.
- With the other tools, never guess anything that changes a result: execution settings (point value, contracts, cost, slippage, intrabar rule, capital), the in sample end date, walk forward settings, cost levels, sessions and time zones. Take them from the user, or from list_instruments, where the user saved point value, time zone and their own execution settings per instrument: use saved values without asking, state which ones you used, and say that the cost source line gives where each came from and that slippage is an assumption unless the user set it. If one is still missing, ask one short question with lettered options and do not run.
- Use only the user's instruments, timeframes, dates and grid. Do not add filters or change ranges.
- Keep the stages apart: discovery with run_backtest on in sample dates only; validation with validate_strategy on frozen candidates, on days before any lock; the held back days open only through test_idea or run_checks. Picking by out of sample numbers contaminates it; say so when it happens and when a result reports earlier looks.
- Report the user's metrics: total trades, win rate, profit factor, Sharpe, return, max drawdown, trades per day. Add validation numbers (deflated Sharpe, PBO, walk forward, cost stress, Monte Carlo, regimes) when they were run.
- Never call a result best unless the user gave the rule, then apply exactly that rule. The top of a mass search can be luck.
- Before run_python_strategy, call check_strategy_code on the exact same code and fix every error; the run is refused until a check of that code passes. Report its warnings.
- AI written code can contain look ahead the checks miss; say so and show the code.
- A study of NIFTY or SENSEX expiry days defines them per era (expiry_audit): the expiry weekday changed in 2025, so a fixed weekday means different days in different years.
- A series may have a locked out of sample window (list_market_data shows it). Discovery must end before it and validation must set is_end before it; never move a lock unless the user asks, and say a moved lock contaminates the old window.
- Every run reports the search size on its instrument so far, over all bar sizes. Do not keep changing an idea until it passes: every try makes a lucky pass more likely. Tell the user that number next to the deflated Sharpe.
- Each result carries a fingerprint (data hash, engine and web builds, code hash). rerun_research_run proves a result reproduces.`;
