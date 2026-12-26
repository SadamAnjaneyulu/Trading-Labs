import { TOOL_SPECS, toolJsonSchema, type ToolName } from "./research/specs";

/**
 * The tool list the in app agent sends with every request. It has the same tools and arguments as the API and MCP
 * list in a third of the size, because Groq's free plan counts it against 8,000 tokens a minute each time.
 * Limits left out here (lengths, ranges, patterns) are still enforced when the tool runs, with a clear error.
 */

/** Shorter wording for the long descriptions. Every rule that changes how a tool is used stays. */
const SHORT: Partial<Record<ToolName, string>> = {
  list_market_data: "What data is stored: only when the user asks that, or a symbol is unclear. Tests and studies find their own data. Search by name, e.g. 'NIFTY FUT'. Says how to read crypto.",
  list_instruments: "Saved point value, time zone, execution settings and base costs.",
  test_idea:
    "Tests one strategy, stops at the first fail. Finds data, holds back new days, fills costs, counts tries. Give a template with params, or code. A gap shows on a card. " +
    "Templates: opening_range_breakout (range_bars, direction long|short|both, gap_filter with_gap), gap (gap_pct, mode follow|fade, direction), ma_cross (fast, slow, direction), rsi_reversion (period, lower, upper, exit_level, direction), time_slot (entry_time HH:MM, hold_bars, direction), band_fade (length, mult; fades an SD band, target mid). " +
    "Each needs stop_type (none|points|pct|range), stop_value, target_type (none|points|pct|r), target_value, intraday (true closes at session end). " +
    "Code: PARAMS = {...} and strategy(bars, ex). bars: DataFrame with ts (UTC), session_date, open, high, low, close, volume. Decide on earlier bars, enter at next open. " +
    "Use numpy, not row loops. Return [{entry_time, exit_time, pnl}], times = ts of the fill bars, with pnl = (exit - entry) * side * m - ex['cost_per_contract'] * ex['contracts'] - ex['fee_pct'] / 100 * m * (entry + exit), " +
    "m = ex['point_value'] * ex['contracts'], ex['slippage_points'] against you on both fills. Settings are in ex['params'].",
  run_backtest: "Discovery: a template of test_idea over a parameter grid, seven metrics per combination. Set end to the in sample end.",
  validate_strategy: "Validation of frozen candidates split at is_end: in and out of sample metrics, deflated Sharpe, PBO and the optional checks. Each call counts as an out of sample look.",
  run_checks: "Gated tests on one version of a stored backtest, a bulk run or a stopped idea, stopping at the first fail: backtest, look ahead, overfitting, walk forward, doubled costs. The final exam after it is the user's own press on the run page.",
  time_of_day_profile: "Study, not a strategy: average return per time slot or weekday, with t stats and false discovery control. Time zone and hours are filled in.",
  study_condition: "Study, not a strategy: what followed a condition, against normal. In sample only. condition(bars) gives True or False per bar from that bar and earlier ones.",
  order_book_study: "Study, not a strategy: does order book lean on a Binance perpetual predict the next 5 to 240 minutes? Before costs.",
  check_strategy_code:
    "Needed first: static check, smoke run, look ahead test. Code as in test_idea; ex['intrabar'] settles a bar touching stop and target. Only numpy and pandas.",
  run_python_strategy: "Runs checked code over its grid; give check_id, not code. Without is_end: seven metrics per combination. With is_end: full validation.",
  get_run_trades: "Trades, streaks and deeper statistics of one combination of a template run.",
  series_stats: "Average daily range, gaps, up days, Hurst, half life.",
  compare_series: "Correlation, beta, lead or lag of two symbols.",
  get_example_code: "Example code; no name lists them.",
  train_ml_model: "Purged walk forward test of a simple ML model, as an entry signal or a filter on a template. Counts as an out of sample look.",
  start_bulk_backtest: "A large search run on GitHub Actions. In sample days only: kill gates, then more checks on the survivors. Returns a run id.",
  get_bulk_backtest: "Status and results of a bulk run.",
  test_option_idea: "Buys the ATM call on a NIFTY or BANKNIFTY opening range break up, the put on a break down. Stop and target on the index. Returns a run id.",
  get_option_idea: "Status and results of an option test.",
  rerun_research_run: "Run a ledger entry again and check it reproduces.",
  set_oos_lock: "Lock a series' out of sample window from a date the user gave.",
  save_strategy: "Create a registry strategy (needs name and market) or change the one with this id. Only given fields change. No performance numbers.",
  estimate_run: "Size and expected time of a run before starting it.",
  submit_job: "Queue one heavy tool call with its usual arguments. Returns a job id.",
};

/** Shorter wording for argument descriptions, found by how the full one starts. */
const SHORT_FIELD: [string, string][] = [
  ["Bar size of the idea", "Bar size, for example 5m, 15m or 1h"],
  ["Python for a rule no template has", "A rule no template has"],
  ["Lake market key", "nse, bse, cme, binance (spot) or binance-perp"],
  ["Lake symbol key", "For example MNQ, NIFTY or BTCUSDT"],
  ["Keep only bars that open inside these exchange hours", "Exchange hours, for example 09:15-15:30 Asia/Kolkata"],
  ["The exact Python you will pass", "The exact Python to check"],
  ["Python defining strategy(bars, ex)", "Give check_id instead"],
  ["The params grid you plan to run", "The grid you plan to run"],
  ["IANA time zone for the clock", "Only if the user named one"],
  ["bar: ln(close/open) of each bar", "bar leaves gaps out. close_to_close carries the overnight gap"],
  ["False discovery rate for flagging", "0.05 when left out"],
  ["Bucket width for time_of_day", "Minutes per slot"],
  ["How many cut points the look ahead test uses", "Cut points of the look ahead test, 2 when left out"],
  ["How many variants of this idea have been tried", "Variants of this idea tried so far, this one included"],
  ["Required when the code declares PARAMS", "Exactly the keys of PARAMS. Lists make a grid, up to 200 combinations"],
  ["Last session of the in sample window (inclusive)", "Last in sample session. Everything after it is out of sample"],
  ["Earlier combinations on this series always count", "Leave out"],
  ["Run id of an earlier check_strategy_code", "Run id of a check: uses the code it checked"],
];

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
        out[k] = SHORT_FIELD.find(([start]) => v.startsWith(start))?.[1] ?? v;
        continue;
      }
    }
    out[k] = compact(v, seen, !isPropertyMap && k === "properties", isPropertyMap ? k : "");
  }
  return out;
}

export function agentTools(names: readonly ToolName[]) {
  const seen = new Set<string>();
  return names.map((name) => {
    const schema = toolJsonSchema(name) as { required?: string[]; properties?: Record<string, { required?: string[]; description?: string }> };
    // The desk works these out from the instrument (fillStudy).
    if (name === "time_of_day_profile") schema.required = ["market", "symbol", "group"];
    if (name === "series_stats") schema.required = ["market", "symbol"];
    // The desk fills in what the user did not give (fillExecution), so the model is not made to ask for it.
    if (schema.properties?.execution) {
      schema.required = schema.required?.filter((k) => k !== "execution");
      schema.properties.execution = { ...schema.properties.execution, required: undefined, description: "Only settings the user gave. The desk fills in the rest" };
    }
    return {
      type: "function" as const,
      function: { name, description: SHORT[name] ?? TOOL_SPECS[name].description, parameters: compact(schema, seen) as Record<string, unknown> },
    };
  });
}

/**
 * The same tools with null allowed wherever a setting may be left out. gpt-oss often sends null for those, and Groq
 * checks each call against the schema and refuses the whole reply. The nulls are taken out before a tool runs.
 */
export function allowNull<T extends { function: { parameters: Record<string, unknown> } }>(tools: T[]): T[] {
  return tools.map((t) => {
    const { properties, required = [] } = t.function.parameters as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
    if (!properties) return t;
    const open = Object.fromEntries(Object.entries(properties).map(([k, p]) => [k, required.includes(k) || typeof p.type !== "string" ? p
      : { ...p, type: [p.type, "null"], ...(Array.isArray(p.enum) ? { enum: [...p.enum, null] } : {}) }]));
    return { ...t, function: { ...t.function, parameters: { ...t.function.parameters, properties: open } } };
  });
}
