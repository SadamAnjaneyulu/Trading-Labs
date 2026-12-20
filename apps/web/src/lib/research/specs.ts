/**
 * The research tool set, defined once and shared by the in app agent, the REST API (/api/v1) and the
 * MCP server (/api/mcp). This file holds only names, descriptions and input schemas, so it has no
 * server dependencies and can be unit tested. The handlers are in tools.ts.
 */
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
  })
  .describe("Execution settings. Every one changes the result: never fill one in that the user did not give.");

const series = {
  market: z.string().min(1).max(64).describe("Lake market key, for example cme or nse"),
  symbol: z.string().min(1).max(64).describe("Lake symbol key, for example MNQ or NIFTYFUT"),
  timeframe: z.string().min(1).max(16).describe("Stored bar timeframe, for example 1m or 5m"),
  start: z.string().max(40).optional().describe("ISO date or datetime, optional"),
  end: z.string().max(40).optional().describe("ISO date or datetime, optional"),
  resample_minutes: z.number().int().min(1).max(1440).optional().describe("Aggregate bars to N minutes inside each session"),
};

const template = z.enum(["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"]);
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

export const backtestSchema = z.object({ ...series, template, params, execution: executionSchema });

export const validateSchema = z.object({
  ...series,
  template,
  params,
  execution: executionSchema,
  is_end: isEnd,
  walk_forward: z
    .object({
      folds: z.number().int().min(2).max(20),
      mode: z.enum(["rolling", "anchored"]),
      select_by: z.enum(["sharpe", "profit_factor", "return_pct", "win_rate"]).describe("Rule that picks the combination on each training chunk"),
    })
    .optional()
    .describe("Walk forward inside the in sample window. Leave out to skip."),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
  regime_lookback: z.number().int().min(5).max(250).optional().describe("Sessions of history for volatility and trend regime labels. Leave out to skip."),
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

export const pythonSchema = z.object({
  ...series,
  code: z.string().min(20).max(20_000).describe("Python defining strategy(bars, ex) that returns a list of {exit_time, pnl}"),
  execution: executionSchema,
  n_trials: z.number().int().min(1).max(1_000_000).describe("How many variants of this idea have been tried so far, this one included. Drives the deflated Sharpe."),
  is_end: isEnd.optional(),
  extra_costs: extraCosts.optional(),
  monte_carlo_runs: mcRuns.optional(),
});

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

export type ToolSpec = { title: string; description: string; input: z.ZodObject; readOnly: boolean };

export const TOOL_SPECS = {
  list_market_data: {
    title: "List market data",
    description: "Bar series in the data lake: market, symbol, timeframe, bars, first and last date. Call before any test.",
    input: z.object({}),
    readOnly: true,
  },
  list_instruments: {
    title: "List instruments",
    description: "The user's contract table: point value, lot size, tick size, exchange time zone, session cutover.",
    input: z.object({}),
    readOnly: true,
  },
  list_templates: {
    title: "List backtest templates",
    description: "Strategy templates the engine can run, with their rules and parameters.",
    input: z.object({}),
    readOnly: true,
  },
  run_backtest: {
    title: "Run a backtest grid (discovery)",
    description:
      "Discovery stage. Runs a template on lake bars over a parameter grid and returns the seven desk metrics for every combination. " +
      "Templates: opening_range_breakout (range_bars, direction), gap (gap_pct, mode follow|fade, direction), ma_cross (fast, slow, direction), " +
      "rsi_reversion (period, lower, upper, exit_level, direction). Every template also needs stop_type (none|points|pct|range), stop_value, " +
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
      "at an overlapping out of sample window is flagged as contaminated. Freeze the candidates on in sample evidence first; picking by out of sample numbers contaminates them.",
    input: validateSchema,
    readOnly: false,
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
  run_python_strategy: {
    title: "Run AI written Python strategy code",
    description:
      "For ideas no template can express. Runs Python strategy(bars, ex) in an isolated sandbox with no network (numpy and pandas only, 2 minute limit) " +
      "on lake bars. bars is a pandas DataFrame sorted by time with ts (UTC), session_date, open, high, low, close, volume; ex holds the execution " +
      "settings. Decide each trade only from bars before the entry bar, fill entries at the next bar open, apply slippage and costs from ex and " +
      "follow ex['intrabar']. Return [{exit_time: ISO string, pnl: number after costs}]. The engine scores the trades, split at is_end when given. " +
      "Results are marked AI written: the code can have look ahead or bugs no check here catches.",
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
      "Runs many ideas and large grids on GitHub Actions in parallel (free runner minutes), for searches too big for run_backtest. Discovery uses in sample " +
      "bars only, with the same fills and costs as run_backtest. The user's kill gates then drop combinations on their in sample metrics, and only the survivors " +
      "get the full validation (out of sample, deflated Sharpe counting every combination of the run plus earlier bulk runs, PBO, optional checks). " +
      "Returns a run id at once; check it with get_bulk_backtest. Ask the user for every setting, gates and max_minutes included.",
    input: bulkSchema,
    readOnly: false,
  },
  get_bulk_backtest: {
    title: "Get a bulk backtest",
    description: "Status of a bulk run, and when finished its discovery rows (seven in sample metrics and deflated Sharpe per combination, paged) and the survivors' validation.",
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
  list_research_runs: {
    title: "List research runs",
    description: "The newest entries of the research ledger: every backtest, validation and profile run, with its id.",
    input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
    readOnly: true,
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
- Never guess anything that changes a result: execution settings (point value, contracts, cost, slippage, intrabar rule, capital), the in sample end date, walk forward settings, cost levels, sessions and time zones. Take them from the user, or point value and time zone from list_instruments. If one is missing, ask one short question with lettered options and do not run.
- Use only the user's instruments, timeframes, dates and grid. Do not add filters or change ranges.
- Keep the stages apart: discovery with run_backtest on in sample dates only; validation with validate_strategy on frozen candidates; the out of sample window is locked. Picking by out of sample numbers contaminates it; say so when it happens and when a result reports earlier looks.
- Report the user's metrics: total trades, win rate, profit factor, Sharpe, return, max drawdown, trades per day. Add validation numbers (deflated Sharpe, PBO, walk forward, cost stress, Monte Carlo, regimes) when they were run.
- Never call a result best unless the user gave the rule, then apply exactly that rule. The top of a mass search can be luck.
- AI written code can contain look ahead; say so and show the code.`;
