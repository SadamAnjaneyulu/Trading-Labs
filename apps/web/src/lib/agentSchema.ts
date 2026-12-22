import { TOOL_SPECS, toolJsonSchema, type ToolName } from "./research/specs";

/**
 * The tool list the in app agent sends with every request. It has the same tools and arguments as the API and MCP
 * list in a third of the size, because Groq's free plan counts it against 8,000 tokens a minute each time.
 * Limits left out here (lengths, ranges, patterns) are still enforced when the tool runs, with a clear error.
 */

/** Shorter wording for the long descriptions. Every rule that changes how a tool is used stays. */
const SHORT: Partial<Record<ToolName, string>> = {
  list_market_data: "Find stored series and their dates. Without search it gives a grouped overview; search by name, for example 'NIFTY FUT' or 'RELIANCE'. Also says how to read crypto.",
  list_instruments: "The user's saved point value, time zone and execution settings, plus published base costs the user can confirm.",
  run_backtest:
    "Discovery: a template over a parameter grid, seven metrics per combination. Templates: opening_range_breakout (range_bars, direction long|short|both), gap (gap_pct, mode follow|fade, direction), " +
    "ma_cross (fast, slow, direction), rsi_reversion (period, lower, upper, exit_level, direction). Every template also needs stop_type (none|points|pct|range), stop_value, target_type (none|points|pct|r), " +
    "target_value, intraday (true closes at session end). Entries fill at the next bar open. Set end to the in sample end.",
  validate_strategy: "Validation of frozen candidates split at is_end: in and out of sample metrics, deflated Sharpe, PBO and the optional checks. Each call counts as an out of sample look.",
  run_checks: "Gated tests on one version of a stored template backtest, stopping at the first fail: backtest, look ahead, overfitting, walk forward, doubled costs, held back sessions.",
  time_of_day_profile: "Study, not a strategy: mean log return per time bucket or weekday, one observation per session, with t stats and false discovery control.",
  order_book_study: "Study, not a strategy: does order book lean on a Binance perpetual predict the next 5 to 240 minutes? Before costs.",
  check_strategy_code:
    "Required before run_python_strategy: static check, smoke run and look ahead test of the exact code. The code defines PARAMS = {...} and strategy(bars, ex). bars is a pandas DataFrame with ts (UTC), session_date, open, high, low, close, volume. " +
    "Decide from bars before the entry bar, fill at the next open, apply ex['slippage_points'], ex['cost_per_contract'], ex['point_value'], ex['contracts'] and ex['intrabar'], read ex['params'], and return [{exit_time, pnl}]. Only numpy and pandas.",
  run_python_strategy: "Runs code that passed check_strategy_code; give check_id, not the code again. Without is_end: seven metrics per combination. With is_end: full in and out of sample validation.",
  get_run_trades: "Trades, streaks and deeper statistics of one combination of a template run.",
  series_stats: "Hurst exponent, variance ratios and half life of mean reversion on one series.",
  get_example_code: "Example strategy code: no name gives the list, a name gives the code.",
  train_ml_model: "Purged walk forward test of a simple ML model, as an entry signal or a filter on a template. Counts as an out of sample look.",
  start_bulk_backtest: "A large search run on GitHub Actions. Kill gates use in sample metrics; survivors get full validation. Returns a run id.",
  get_bulk_backtest: "Status and results of a bulk run.",
  rerun_research_run: "Run a ledger entry again and check it reproduces.",
  set_oos_lock: "Lock a series' out of sample window from a date the user gave.",
  save_strategy: "Create a registry strategy (needs name and market) or change the one with this id. Only given fields change. No performance numbers.",
  estimate_run: "Size and expected time of a run before starting it.",
  submit_job: "Queue one heavy tool call with its usual arguments. Returns a job id.",
};

const DROP = new Set(["$schema", "additionalProperties", "propertyNames", "minLength", "maxLength", "minItems", "maxItems", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]);

/** `seen` holds descriptions and nested objects already given, so a shared field such as execution is explained once. */
function compact(node: unknown, seen: Set<string>, isPropertyMap = false, name = ""): unknown {
  if (Array.isArray(node)) return node.map((x) => compact(x, seen));
  if (!node || typeof node !== "object") return node;
  const o = node as Record<string, unknown>;
  if (!isPropertyMap && Array.isArray(o.anyOf) && o.anyOf.every((x) => x && typeof x === "object" && "const" in x))
    return compact({ ...o, anyOf: undefined, type: "number", enum: o.anyOf.map((x) => (x as { const: unknown }).const) }, seen);
  if (name && !isPropertyMap && o.type === "object" && o.properties) {
    const key = `${name}:${Object.keys(o.properties).join()}`;
    if (seen.has(key)) return { type: "object", description: `Same fields as ${name} above` };
    seen.add(key);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    if (!isPropertyMap) {
      if (DROP.has(k)) continue;
      if (k === "description" && typeof v === "string") {
        if (seen.has(v)) continue;
        seen.add(v);
      }
    }
    out[k] = compact(v, seen, !isPropertyMap && k === "properties", isPropertyMap ? k : "");
  }
  return out;
}

export function agentTools(names: readonly ToolName[]) {
  const seen = new Set<string>();
  return names.map((name) => {
    const schema = toolJsonSchema(name);
    return {
      type: "function" as const,
      function: { name, description: SHORT[name] ?? TOOL_SPECS[name].description, parameters: compact(schema, seen) as Record<string, unknown> },
    };
  });
}
