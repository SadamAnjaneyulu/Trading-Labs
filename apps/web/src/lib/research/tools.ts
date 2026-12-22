import "server-only";
import { z } from "zod";
import { DEFAULT_GATES, GATES, type GateThresholds, type Validation } from "@/lib/constants";
import { evaluateGates } from "@/lib/gates";
import { initial, PaperError } from "@/lib/paper";
import { applyPaper, books } from "@/lib/paperStore";
import { currencyFor } from "@/lib/propDesk";
import { simulateFunded, type RulesInput } from "@/lib/fundedRun";
import { db } from "@/lib/db";
import { BASE_COSTS, withExchangeFee } from "@/lib/baseCosts";
import { BACKTEST_RULE, sawAfter, summariseChecks } from "@/lib/checks";
import { CRYPTO_NOTE, expectedBars, isCryptoMarket } from "@/lib/binance";
import { engine, EngineError, type BacktestResult, type BarsResult, type BulkRow, type EngineFingerprint, type MlResult, type OrderBookStudy, type ScoreResult, type TimeProfileResult, type ValidateResult } from "@/lib/engine";
import { runPythonCheck, runPythonGrid, runPythonStrategy } from "@/lib/codeRunner";
import { bulkRunState, dispatchBulk } from "@/lib/bulk";
import { withEngineSlot } from "@/lib/slots";
import { isToolName, TOOL_SPECS, type ToolName } from "./specs";
import {
  summariseFunded,
  pageStoredRows, summariseBacktest, summariseCodeCheck, summariseDeep, summariseOrderBook, summariseProfile, summariseRerun, summariseScore, summariseSeriesStats, summariseValidation,
  type CodeCheckSummary, type OosLookInfo,
} from "./format";
import { diffPaths, makeFingerprint, sha256Hex, type RunFingerprint } from "./fingerprint";
import { compareCut, lookaheadPassed, pickCuts } from "./lookahead";
import { describeCoverage, describeOptions, INDIA_HOURS_NOTE, searchSeries } from "./coverage";
import { bulkCombinations, expandCodeGrid, gridSize } from "./grid";
import { checkExecution, type SettingSource } from "@/lib/research/executionSource";
import { checkLock } from "./oosLock";
import { tradeStats, type ListedTrade } from "./tradeStats";
import { EXAMPLES, exampleByName } from "./examples";
import { scheduleDrain } from "./jobs";

/**
 * Handlers for the research tool set. One code path for the in app agent, the REST API and MCP,
 * so every caller gets the same checks, the same research ledger entries and the same OOS tracking.
 */

export type ToolContext = { userId: string; via: "agent" | "api" | "mcp" | "app"; client?: string; t0?: number; sources?: Record<string, SettingSource> };
/** summary: plain text for a model or a terminal. data: the full JSON result. */
export type ToolResult = { summary: string; data: unknown; runId?: string };

export class ToolInputError extends Error {}

const MAX_CODE_BARS = 200_000;
const MAX_STORED_CHARS = 1_500_000;
const PAGE = 25;

function parse<N extends ToolName>(name: N, args: unknown): z.infer<(typeof TOOL_SPECS)[N]["input"]> {
  const r = TOOL_SPECS[name].input.safeParse(args ?? {});
  if (!r.success)
    throw new ToolInputError(
      `Invalid ${name} request: ${r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
    );
  return r.data as z.infer<(typeof TOOL_SPECS)[N]["input"]>;
}

/** Bars from the engine's column layout to the CSV the sandbox harness reads. */
export function barsToCsv(b: BarsResult): string {
  const c = b.columns;
  const cols = ["ts", "session_date", "open", "high", "low", "close", "volume"];
  const lines = [cols.join(",")];
  for (let i = 0; i < b.rows; i++) lines.push(cols.map((k) => String(c[k]?.[i] ?? "")).join(","));
  return lines.join("\n");
}

/** Keep a stored result under the size limit by dropping per row extras first, then rows. */
function storable(data: Record<string, unknown>): Record<string, unknown> {
  if (JSON.stringify(data).length <= MAX_STORED_CHARS) return data;
  const rows = Array.isArray(data.rows) ? (data.rows as Record<string, unknown>[]) : null;
  if (rows) {
    const slim = { ...data, rows: rows.map(({ monte_carlo: _m, regimes: _r, cost_stress: _c, ...rest }) => rest), stored_note: "Per row Monte Carlo, regimes and cost stress were left out of the stored copy to fit the size limit." };
    if (JSON.stringify(slim).length <= MAX_STORED_CHARS) return slim;
  }
  return { ...data, rows: undefined, buckets: undefined, stored_note: "The result was too large to store in full." };
}

async function ledger(ctx: ToolContext, entry: { label: string; grid: unknown; combinations: number; dataset: unknown; summary: Record<string, unknown> }) {
  const row = await db.searchRun
    .create({
      data: {
        userId: ctx.userId, label: entry.label, grid: entry.grid as object, combinations: entry.combinations,
        dataset: { ...(entry.dataset as object), ...(ctx.sources ? { sources: ctx.sources } : {}) }, summary: storable({ ...entry.summary, via: ctx.via, client: ctx.client ?? null, ms: ctx.t0 ? Date.now() - ctx.t0 : null }) as object,
      },
      select: { id: true },
    })
    .catch((e) => {
      console.error("research ledger write failed", e);
      return null;
    });
  return row?.id;
}

/** Count earlier looks at an overlapping out of sample window on the same series, then log this one.
 * A resampled series is the same days of the same stored bars, so every bar size made from it counts. */
async function oosLook(userId: string, series: string, first: string, last: string, label: string): Promise<OosLookInfo> {
  const f = new Date(`${first}T00:00:00Z`);
  const l = new Date(`${last}T00:00:00Z`);
  const stored = series.split("@")[0];
  const looksBefore = await db.oosLook.count({ where: { userId, OR: [{ series: stored }, { series: { startsWith: `${stored}@` } }], oosFirst: { lte: l }, oosLast: { gte: f } } });
  await db.oosLook.create({ data: { userId, series, oosFirst: f, oosLast: l, label: label.slice(0, 200) } }).catch(() => null);
  return { looksBefore };
}

const seriesKey = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number }) =>
  `${a.market}/${a.symbol}/${a.timeframe}${a.resample_minutes ? `@${a.resample_minutes}m` : ""}`;

const lockSeries = (a: { market: string; symbol: string; timeframe: string }) => `${a.market}/${a.symbol}/${a.timeframe}`;

async function lockStart(userId: string, a: { market: string; symbol: string; timeframe: string }): Promise<string | null> {
  const l = await db.oosLock.findUnique({ where: { userId_series: { userId, series: lockSeries(a) } }, select: { oosStart: true } });
  return l ? l.oosStart.toISOString().slice(0, 10) : null;
}

/** Refuses a run that would read a locked out of sample window outside a validation. */
async function enforceLock(userId: string, a: { market: string; symbol: string; timeframe: string; end?: string; is_end?: string }) {
  const r = checkLock(await lockStart(userId, a), a, lockSeries(a));
  if (!r.ok) throw new ToolInputError(r.message);
}

const TRIAL_KINDS = ["backtest", "validation", "code", "code_grid"];

/** Combinations already tested on this series (strategy, ML and bulk runs), for the search size gauge. */
async function searchSize(userId: string, a: { market: string; symbol: string; timeframe: string }) {
  const r = await db.searchRun.aggregate({
    where: {
      userId,
      AND: [{ dataset: { path: ["market"], equals: a.market } }, { dataset: { path: ["symbol"], equals: a.symbol } }, { dataset: { path: ["timeframe"], equals: a.timeframe } }],
      OR: [...TRIAL_KINDS.map((k) => ({ summary: { path: ["kind"], equals: k } })), { label: { startsWith: "ML: " } }],
    },
    _sum: { combinations: true },
    _count: { _all: true },
  });
  // A bulk run covers many series, so its share of this one is counted from its stored grid.
  const bulk = bulkCombinations(await db.searchRun.findMany({ where: { userId, label: { startsWith: "Bulk: " } }, select: { grid: true, summary: true } }), a);
  return { combinations: (r._sum.combinations ?? 0) + bulk.combinations, runs: r._count._all + bulk.runs };
}

const gauge = (a: { market: string; symbol: string; timeframe: string }, before: { combinations: number; runs: number }, now: number, counted: boolean) =>
  `\nSearch size on ${lockSeries(a)}: ${before.combinations + now} combinations over ${before.runs + 1} runs, this one included.` +
  (counted ? " The deflated Sharpe counts all of them." : ` The deflated Sharpe counts this run's ${now} only; count_prior_trials counts all.`);

const dataset = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number; hours?: string; start?: string; end?: string }, extra: Record<string, unknown>) => ({
  market: a.market, symbol: a.symbol, timeframe: a.timeframe, resample_minutes: a.resample_minutes ?? null, ...(a.hours ? { hours: a.hours } : {}), start: a.start ?? null, end: a.end ?? null, ...extra,
});

type Slot = <T>(fn: () => Promise<T>) => Promise<T>;
type WithCode<T> = T & { code: string };
type PythonArgs = WithCode<z.infer<(typeof TOOL_SPECS)["run_python_strategy"]["input"]>>;
type CheckArgs = WithCode<z.infer<(typeof TOOL_SPECS)["check_strategy_code"]["input"]>>;

function needCode<T extends { code?: string }>(a: T): WithCode<T> {
  if (!a.code) throw new ToolInputError("Give code, check_id of an earlier check, or code_name of code saved with save_strategy_code.");
  return a as WithCode<T>;
}

/** code_name or check_id in place of code: the stored code is put into the request, so the ledger keeps the exact code that ran. */
async function resolveCode(userId: string, args: unknown): Promise<unknown> {
  if (!args || typeof args !== "object") return args;
  const o = args as Record<string, unknown>;
  if (typeof o.check_id === "string") {
    if (o.code !== undefined || o.code_name !== undefined) throw new ToolInputError("Give only one of code, code_name and check_id.");
    const run = await db.searchRun.findFirst({ where: { id: o.check_id, userId, summary: { path: ["kind"], equals: "code_check" } }, select: { grid: true } });
    const code = (run?.grid as { code?: unknown } | null)?.code;
    if (typeof code !== "string") throw new ToolInputError(`No code check with id ${o.check_id}. Use the run id that check_strategy_code returned.`);
    const { check_id: _c, ...rest } = o;
    return { ...rest, code };
  }
  if (typeof o.code_name !== "string") return args;
  if (o.code !== undefined) throw new ToolInputError("Give code or code_name, not both.");
  const row = await db.strategyCode.findFirst({
    where: { userId, name: o.code_name, ...(typeof o.code_version === "number" ? { version: o.code_version } : {}) },
    orderBy: { version: "desc" }, select: { code: true, version: true },
  });
  if (!row) throw new ToolInputError(`No saved code named ${o.code_name}${typeof o.code_version === "number" ? ` version ${o.code_version}` : ""}.`);
  const { code_name: _n, code_version: _v, ...rest } = o;
  return { ...rest, code: row.code };
}

async function saveCode(ctx: ToolContext, name: string, code: string) {
  const last = await db.strategyCode.findFirst({ where: { userId: ctx.userId, name }, orderBy: { version: "desc" }, select: { version: true } });
  const version = (last?.version ?? 0) + 1;
  await db.strategyCode.create({ data: { userId: ctx.userId, name, version, code, sha256: sha256Hex(code), source: [ctx.via, ctx.client].filter(Boolean).join(" ") } });
  const check = await engine.codeCheck({ code });
  const lines = [...check.errors.map((e) => `Error${e.line ? `, line ${e.line}` : ""}: ${e.message}`), ...check.warnings.map((w) => `Warning${w.line ? `, line ${w.line}` : ""}: ${w.message}`)];
  return {
    summary: `Saved ${name} version ${version}. Static check: ${check.ok ? "no errors" : "ERRORS, fix before running"}.${lines.length ? `\n${lines.join("\n")}` : ""}\nRun check_strategy_code with code_name ${name} for the full check.`,
    data: { name, version, sha256: sha256Hex(code), static: check },
  };
}

async function codeBars(slot: Slot, a: { market: string; symbol: string; timeframe: string; start?: string; end?: string; resample_minutes?: number; hours?: string }) {
  const bars = await slot(() =>
    engine.lakeBars({ market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: a.start, end: a.end, limit: MAX_CODE_BARS, resample_minutes: a.resample_minutes, hours: a.hours }),
  );
  if (!bars.rows) throw new EngineError("No bars for that market, symbol, timeframe and date range.");
  if (bars.truncated) throw new EngineError(`More than ${MAX_CODE_BARS.toLocaleString("en-US")} bars; narrow the dates or resample.`);
  return bars;
}

/** Run AI code and score its trades. Shared by run_python_strategy and its rerun. */
async function pythonRun(slot: Slot, a: PythonArgs) {
  const bars = await codeBars(slot, a);
  const run = await runPythonStrategy(a.code, barsToCsv(bars), a.execution);
  const ts = bars.columns.ts as string[];
  const meta = { market: a.market, symbol: a.symbol, timeframe: a.timeframe, bars: bars.rows, first: ts[0], last: ts[ts.length - 1], execution: a.execution, trades: run.trades, code: a.code };
  const score: ScoreResult | null = run.trades
    ? await slot(() =>
        engine.score({
          trades_csv: run.tradesCsv, capital: a.execution.capital, days_per_year: a.execution.days_per_year ?? 252, n_trials: a.n_trials,
          is_end: a.is_end, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0,
          // The days tested, so Sharpe and trades per day cover the whole period and not first trade to last.
          sessions: [...new Set(bars.columns.session_date as string[])],
        }),
      )
    : null;
  return { bars, run, meta, score, result: { trades_csv: run.tradesCsv, score } };
}

/** AI code with PARAMS: one sandbox run per combination, then the engine scores or validates the grid. */
async function pythonGrid(slot: Slot, a: PythonArgs, declared: string[], priorTrials = 0) {
  if (!a.params) throw new ToolInputError(`The code declares PARAMS (${declared.join(", ")}); give params with a value or a list for each.`);
  let combos;
  try {
    combos = expandCodeGrid(a.params, declared);
  } catch (e) {
    throw new ToolInputError(e instanceof Error ? e.message : String(e));
  }
  if (!a.is_end && (a.walk_forward || a.extra_costs?.length || a.monte_carlo_runs || a.regime_lookback))
    throw new ToolInputError("Walk forward, cost stress, Monte Carlo and regimes need is_end.");
  const bars = await codeBars(slot, a);
  const run = await runPythonGrid(a.code, barsToCsv(bars), a.execution, combos);
  if (!run.ok) throw new EngineError(`The code failed: ${run.error}${run.trace ? `\n${run.trace}` : ""}`);
  const r = await slot(() =>
    engine.codeGrid({
      market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: a.start, end: a.end, resample_minutes: a.resample_minutes, hours: a.hours,
      combos, trades_csv: run.tradesCsv, execution: a.execution, is_end: a.is_end, walk_forward: a.walk_forward,
      extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0, regime_lookback: a.regime_lookback,
      ...(a.is_end ? { prior_trials: priorTrials } : {}),
    }),
  );
  return { r, combos, bars, log: run.stdout };
}

/** The three checks of check_strategy_code. Reports no P&L, only trade identity. */
async function codeCheck(slot: Slot, a: CheckArgs): Promise<{ check: CodeCheckSummary & { kind: "code_check" }; engineFp?: EngineFingerprint }> {
  const stat = await engine.codeCheck({ code: a.code });
  const check: CodeCheckSummary & { kind: "code_check" } = { kind: "code_check", passed: false, static: stat, smoke: null, lookahead: [], run_error: null };
  if (!stat.ok) return { check };
  const bars = await codeBars(slot, a);
  const cuts = pickCuts(bars.columns.session_date as string[], a.lookahead_cuts ?? 2);
  if (!cuts.length) {
    check.run_error = "The window has too few sessions for the look ahead test. Widen the dates.";
    return { check, engineFp: bars.fingerprint };
  }
  const run = await runPythonCheck(a.code, barsToCsv(bars), a.execution, cuts, stat.params ?? {});
  if (!run.ok) {
    check.run_error = `The code failed: ${run.error}${run.trace ? `\n${run.trace}` : ""}`;
    return { check, engineFp: bars.fingerprint };
  }
  check.smoke = { bars: bars.rows, trades: run.full.length };
  check.lookahead = run.cuts.map((c) => compareCut(run.full, c));
  // The grid's two ends as well: a look ahead that only shows with other numbers would pass on the defaults.
  if (a.params) {
    let combos;
    try {
      combos = expandCodeGrid(a.params, Object.keys(stat.params ?? {}));
    } catch (e) {
      throw new ToolInputError(e instanceof Error ? e.message : String(e));
    }
    const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
    const ends = [combos[0], combos[combos.length - 1]].filter((c, i, all) => !same(c, stat.params) && all.findIndex((x) => same(x, c)) === i);
    check.more = await Promise.all(ends.map(async (params) => {
      const x = await runPythonCheck(a.code, barsToCsv(bars), a.execution, cuts, params);
      return x.ok ? { params, trades: x.full.length, lookahead: x.cuts.map((c) => compareCut(x.full, c)), run_error: null } : { params, trades: 0, lookahead: [], run_error: x.error };
    }));
  }
  check.passed = lookaheadPassed(check.lookahead) && (check.more ?? []).every((m) => lookaheadPassed(m.lookahead));
  return { check, engineFp: bars.fingerprint };
}

/** The same thresholds the Gates page uses: the defaults until the user saves their own. */
async function effectiveGates(userId: string): Promise<GateThresholds> {
  const s = await db.settings.findUnique({ where: { userId } });
  return s ? (s.gates as GateThresholds) : DEFAULT_GATES;
}

/** Refuses a wrong lot size before anything runs. Returns where each setting came from for a single series request. */
async function checkSettings(userId: string, args: unknown): Promise<Record<string, SettingSource> | undefined> {
  const a = (args ?? {}) as { ideas?: unknown };
  let sources: Record<string, SettingSource> | undefined;
  for (const item of Array.isArray(a.ideas) ? a.ideas : [a]) {
    const { market, symbol, execution } = (item ?? {}) as { market?: unknown; symbol?: unknown; execution?: unknown };
    if (typeof market !== "string" || typeof symbol !== "string" || !execution || typeof execution !== "object") continue;
    const saved = await db.instrument.findFirst({
      where: { userId, market: { equals: market, mode: "insensitive" }, symbol: { equals: symbol, mode: "insensitive" } },
      select: { pointValue: true, costPerContract: true, slippagePoints: true, contracts: true, capital: true, intrabar: true },
    });
    const r = checkExecution(symbol, execution as Record<string, unknown>, saved);
    if ("error" in r) throw new ToolInputError(r.error);
    if (!Array.isArray(a.ideas)) sources = r.sources;
  }
  return sources;
}

export async function runTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolResult> {
  if (!isToolName(name)) throw new ToolInputError(`Unknown tool ${name}`);
  ctx = { ...ctx, t0: Date.now() };
  if (name === "check_strategy_code" || name === "run_python_strategy") args = await resolveCode(ctx.userId, args);
  const slot = <T,>(fn: () => Promise<T>) => withEngineSlot(ctx.userId, fn);
  // A crypto test given no fee is charged the exchange's published one, and the run says so.
  const priced = ["run_backtest", "validate_strategy", "train_ml_model", "start_bulk_backtest"].includes(name) ? withExchangeFee(args) : { args, added: false };
  args = priced.args;
  ctx.sources = await checkSettings(ctx.userId, args);
  if (priced.added && ctx.sources) ctx.sources.fee_pct = "published exchange fee";

  switch (name) {
    case "list_market_data": {
      const a = parse(name, args);
      const { series, options } = await engine.lakeHoldings();
      const locks = new Map((await db.oosLock.findMany({ where: { userId: ctx.userId }, select: { series: true, oosStart: true } })).map((l) => [l.series, l.oosStart.toISOString().slice(0, 10)]));
      const cryptoLocks = [...locks].filter(([k]) => isCryptoMarket(k.split("/")[0])).map(([k, d]) => `${k} from ${d}`);
      const found = searchSeries(series, a.search);
      const india = found.some((s) => s.market === "nse" || s.market === "bse");
      return {
        summary: `${describeCoverage(series, locks, a.search)}${options.length ? `\n\n${describeOptions(options)}` : ""}${india ? `\n\n${INDIA_HOURS_NOTE}` : ""}\n\n${CRYPTO_NOTE}${cryptoLocks.length ? `\nLocked crypto series: ${cryptoLocks.join("; ")}` : ""}`,
        data: found,
      };
    }
    case "list_instruments": {
      parse(name, args);
      const rows = await db.instrument.findMany({
        where: { userId: ctx.userId },
        select: {
          market: true, symbol: true, name: true, assetClass: true, exchange: true, currency: true, timezone: true, sessionCutover: true, tickSize: true, pointValue: true, lotSize: true,
          costPerContract: true, slippagePoints: true, contracts: true, capital: true, intrabar: true, costSource: true,
        },
        orderBy: [{ market: "asc" }, { symbol: "asc" }],
      });
      const saved = new Set(rows.map((r) => r.symbol.toUpperCase()));
      const published = Object.entries(BASE_COSTS).filter(([k]) => !saved.has(k) && !saved.has(k.replace(/FUT$/, "")));
      const base = published.length
        ? `\n\nPublished base costs for instruments not saved, per contract. ${ctx.via === "agent" ? "Use one when the user gave no cost, and list it as an assumption." : "Suggestions: use one only after the user confirms it, and say slippage is an assumption."}\n${published.map(([k, b]) => `${k}: point value ${b.pointValue}, round trip cost ${b.costPerContract} ${b.currency}, slippage ${b.slippagePoints} points, ${b.timezone}`).join("\n")}\nStill the user's own choice: contracts, capital, intrabar rule.`
        : "";
      return { summary: (rows.length ? JSON.stringify(rows) : "No instrument is saved yet. Ask the user for the execution settings a backtest needs.") + base, data: rows };
    }
    case "list_templates": {
      parse(name, args);
      const t = await engine.templates();
      return {
        summary: Object.entries(t.templates).map(([k, v]) => `${k}(${Object.keys(v.params).join(", ")}): ${v.doc}`).join("\n"),
        data: t.templates,
      };
    }
    case "run_backtest": {
      const a = parse(name, args);
      await enforceLock(ctx.userId, a);
      const before = await searchSize(ctx.userId, a);
      const r: BacktestResult = await slot(() => engine.backtest(a));
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, {
        label: `Backtest: ${a.template} on ${a.symbol} ${a.timeframe}`, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { from: r.first_session, to: r.last_session, bars: r.bars, execution: r.execution, request: a, fingerprint }),
        summary: { kind: "backtest", template: a.template, rows: r.rows },
      });
      return { summary: summariseBacktest(r, { offset: 0, limit: PAGE }, runId) + gauge(a, before, r.combinations, false), data: r, runId };
    }
    case "validate_strategy": {
      const { count_prior_trials, ...a } = parse(name, args);
      await enforceLock(ctx.userId, a);
      const before = await searchSize(ctx.userId, a);
      const prior = count_prior_trials ? before.combinations : 0;
      const r: ValidateResult = await slot(() => engine.validate({ ...a, prior_trials: prior }));
      const label = `Validation: ${a.template} on ${a.symbol} ${a.timeframe}`;
      const oos = await oosLook(ctx.userId, seriesKey(a), r.out_of_sample.first, r.out_of_sample.last, label);
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, {
        label, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { is_end: a.is_end, in_sample: r.in_sample, out_of_sample: r.out_of_sample, execution: r.execution, bars: r.bars, request: { ...a, count_prior_trials }, prior_trials: prior, fingerprint }),
        summary: { kind: "validation", ...r, oos_looks_before: oos.looksBefore },
      });
      return { summary: summariseValidation(r, oos, { offset: 0, limit: PAGE }, runId) + gauge(a, before, r.combinations, Boolean(count_prior_trials)), data: { ...r, oos_looks_before: oos.looksBefore }, runId };
    }
    case "run_checks": {
      const a = parse(name, args);
      // Seeing the held back days early cannot be undone, so only the user's own button does it.
      if (ctx.via !== "app" && a.go_past?.includes("held_back"))
        throw new ToolInputError("Only the user can open the held back days after a fail: the button on the run page does it.");
      const src = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!src) throw new ToolInputError("No research run with that id.");
      const from = (src.summary ?? {}) as { kind?: string; rows?: unknown[] };
      if (from.kind !== "backtest" && from.kind !== "validation")
        throw new ToolInputError("These tests cover template backtests and validations. For AI written code, check_strategy_code runs the look ahead test.");
      const ds = (src.dataset ?? {}) as { request?: unknown; to?: string; is_end?: string };
      if (ds.request === undefined) throw new ToolInputError("This run was saved before reruns were recorded, so its settings are not on file. Run the backtest again.");
      const versions = from.rows?.length ?? src.combinations;
      if (a.combination === undefined && versions > 1) throw new ToolInputError(`This run has ${versions} versions. Say which one with combination.`);
      const combination = a.combination ?? 1;
      const stored = withExchangeFee(ds.request);
      const sources = await checkSettings(ctx.userId, stored.args);
      ctx.sources = sources && stored.added ? { ...sources, fee_pct: "published exchange fee" } : sources;
      const req = parse("run_backtest", stored.args);
      const isEnd = a.is_end ?? ds.is_end ?? ds.to;
      if (!isEnd) throw new ToolInputError("Give is_end: the sessions after it are held back.");
      // No end: the held back sessions are the ones after is_end, which the first backtest may have stopped short of.
      const { end: _end, ...series } = req;
      await enforceLock(ctx.userId, { ...series, is_end: isEnd });
      const before = await searchSize(ctx.userId, series);
      const label = `Checks: ${series.template} on ${series.symbol} ${series.timeframe}`;
      let r;
      try {
        r = await slot(async () =>
          engine.checks({
            ...series, is_end: isEnd, combination, rule: BACKTEST_RULE, limits: await effectiveGates(ctx.userId),
            prior_trials: Math.max(0, before.combinations - src.combinations), go_past: a.go_past ?? [],
          }),
        );
      } catch (e) {
        if (e instanceof Error && e.message.includes("is_end must leave"))
          throw new ToolInputError(`There are no sessions after ${isEnd} to hold back. Give an earlier is_end. Because the first backtest already showed those days, the last step will be marked as seen.`);
        throw e;
      }
      let seen = 0;
      if (r.opened_held_back) {
        const earlier = await db.searchRun.findMany({
          where: {
            userId: ctx.userId,
            OR: [
              { AND: [{ dataset: { path: ["market"], equals: series.market } }, { dataset: { path: ["symbol"], equals: series.symbol } }, { dataset: { path: ["timeframe"], equals: series.timeframe } }] },
              { label: { startsWith: "Bulk: " } },
            ],
          },
          select: { dataset: true, summary: true },
        });
        const looks = await oosLook(ctx.userId, seriesKey(series), r.held_back.first, r.held_back.last, label);
        seen = looks.looksBefore + sawAfter(earlier, isEnd, lockSeries(series));
        const last = r.steps.at(-1)!;
        if (seen) {
          last.status = "contaminated";
          last.note = `These days were already shown by ${seen} earlier run${seen === 1 ? "" : "s"}. CONTAMINATED OOS: not independent evidence.`;
        }
      }
      const { fingerprint: engineFp, ...result } = r;
      const request = { ...series, id: a.id, combination, is_end: isEnd, go_past: a.go_past ?? [] };
      const runId = await ledger(ctx, {
        label, grid: { of: src.id, combination, is_end: isEnd }, combinations: r.combinations,
        dataset: dataset(series, { of: src.id, is_end: isEnd, execution: r.execution, request, fingerprint: makeFingerprint({ engine: engineFp, request, result }) }),
        summary: { kind: "checks", of: src.id, seen_before: seen, ...result },
      });
      return { summary: summariseChecks(r, runId), data: result, runId };
    }
    case "time_of_day_profile": {
      const a = parse(name, args);
      await enforceLock(ctx.userId, a);
      const r: TimeProfileResult = await slot(() => engine.timeProfile(a));
      let oos: OosLookInfo | null = null;
      if (a.is_end) oos = await oosLook(ctx.userId, seriesKey(a), nextDay(a.is_end), r.last_session, `Time profile ${a.group} ${a.bucket_minutes}m`);
      const runId = await ledger(ctx, {
        label: `Time profile: ${a.group === "weekday" ? "weekday" : `${a.bucket_minutes} min`} on ${a.symbol} ${a.timeframe}`,
        grid: { group: a.group, bucket_minutes: a.bucket_minutes, return_kind: a.return_kind, fdr_alpha: a.fdr_alpha, tz: a.tz },
        combinations: r.tests,
        dataset: dataset(a, { is_end: a.is_end ?? null, sessions: r.sessions, request: a, fingerprint: makeFingerprint({ engine: r.fingerprint, request: a, result: r }) }),
        summary: { kind: "time_profile", ...r, oos_looks_before: oos?.looksBefore ?? null },
      });
      let summary = summariseProfile(r, { offset: 0, limit: 120 }, runId, ctx.via === "agent" ? 15 : undefined);
      if (oos?.looksBefore) summary += `\nCONTAMINATED OOS: this out of sample window on this series was looked at ${oos.looksBefore} times before.`;
      return { summary, data: { ...r, oos_looks_before: oos?.looksBefore ?? null }, runId };
    }
    case "order_book_study": {
      const a = parse(name, args);
      // The study reads returns, so the earliest lock on any timeframe of this perpetual applies.
      const series = `binance-perp/${a.symbol}`;
      const lock = await db.oosLock.findFirst({ where: { userId: ctx.userId, series: { startsWith: `${series}/` } }, orderBy: { oosStart: "asc" }, select: { oosStart: true } });
      // A crypto session is one UTC day and the study reads nothing after its last day.
      const locked = lock?.oosStart.toISOString().slice(0, 10);
      if (locked && a.end >= locked) throw new ToolInputError(`${series} has its out of sample window locked from ${locked}. Set the last day before ${locked}.`);
      const r: OrderBookStudy = await slot(() => engine.orderBook(a));
      const runId = await ledger(ctx, {
        label: `Order book study: ${a.symbol}`, grid: { bands: [...new Set(r.rows.map((x) => x.band_pct))], horizons: [...new Set(r.rows.map((x) => x.horizon_minutes))] },
        combinations: r.tests, dataset: dataset({ market: "binance-perp", symbol: a.symbol, timeframe: "5m", start: a.start, end: a.end }, { request: a }),
        summary: { kind: "order_book", ...r },
      });
      return { summary: summariseOrderBook(r, runId), data: r, runId };
    }
    case "check_strategy_code": {
      const a = needCode(parse(name, args));
      await enforceLock(ctx.userId, a);
      const { check, engineFp } = await codeCheck(slot, a);
      const fingerprint = makeFingerprint({ engine: engineFp, code: a.code, request: a, result: check });
      const runId = await ledger(ctx, {
        label: `Code check: ${a.symbol} ${a.timeframe}`, grid: { code: a.code }, combinations: 0,
        dataset: dataset(a, { request: a, fingerprint }), summary: check,
      });
      return { summary: summariseCodeCheck(check, runId), data: { ...check, code_sha256: fingerprint.code_sha256 }, runId };
    }
    case "train_ml_model": {
      const a = parse(name, args);
      await enforceLock(ctx.userId, a);
      const key = seriesKey(a);
      // Every earlier ML combination on this series counts toward the deflated Sharpe's trials.
      const prior = await db.searchRun.aggregate({ where: { userId: ctx.userId, label: { startsWith: `ML: ` }, dataset: { path: ["series"], equals: key } }, _sum: { combinations: true } });
      const priorTrials = prior._sum.combinations ?? 0;
      const r: MlResult = await slot(() => engine.ml({ ...a, prior_trials: priorTrials, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0 }));
      const label = `ML: ${a.model} ${a.mode} on ${a.symbol} ${a.timeframe}`;
      const oos = await oosLook(ctx.userId, key, r.out_of_sample.first, r.out_of_sample.last, label);
      const runId = await ledger(ctx, {
        label, grid: { model_params: a.model_params, features: a.features, thresholds: a.thresholds, exits: a.exits ?? null, template: a.template ?? null, template_params: a.template_params ?? null },
        combinations: r.combinations,
        dataset: dataset(a, { series: key, is_end: a.is_end, folds: a.folds, train_mode: a.train_mode, oos_mode: a.oos_mode, in_sample: r.in_sample, out_of_sample: r.out_of_sample, execution: r.execution }),
        summary: { ...r, oos_looks_before: oos.looksBefore },
      });
      const pct = (v: number | null) => (v == null ? "n/a" : `${v.toFixed(1)}%`);
      const ic = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
      const models = r.models
        .map((m) => {
          const d = m.diagnostics;
          const top = Object.entries(m.feature_weight).filter(([, w]) => w != null).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).slice(0, 3).map(([f]) => f);
          return `Model ${JSON.stringify(m.model_settings)}${m.intraday_label ? " (intraday label)" : ""}: hit rate IS ${pct(d.in_sample.hit_rate)} OOS ${pct(d.out_of_sample.hit_rate)}, information coefficient IS ${ic(d.in_sample.information_coefficient)} OOS ${ic(d.out_of_sample.information_coefficient)}, top features ${top.join(", ") || "none"}`;
        })
        .join("\n");
      const head = `Prior ML combinations on this series: ${priorTrials} (counted in the deflated Sharpe).${r.unfiltered ? `\nTemplate without the filter: IS ${JSON.stringify(r.unfiltered.in_sample)} | OOS ${JSON.stringify(r.unfiltered.out_of_sample)}` : ""}`;
      return {
        summary: `${models}\n${head}\n${summariseValidation({ ...r, template: `ML ${a.model} (${a.mode})` }, oos, { offset: 0, limit: PAGE }, runId)}`,
        data: { ...r, prior_trials: priorTrials, oos_looks_before: oos.looksBefore },
        runId,
      };
    }
    case "start_bulk_backtest": {
      const a = parse(name, args);
      const combos = a.ideas.reduce((n, i) => n + gridSize(i.params), 0);
      if (combos > 50_000) throw new ToolInputError(`${combos.toLocaleString("en-US")} combinations; the limit per bulk run is 50,000.`);
      for (const i of a.ideas) await enforceLock(ctx.userId, { ...i, is_end: a.is_end });
      // Every earlier bulk combination that ran counts toward this run's deflated Sharpe (runs GitHub refused are left out).
      const prior = await db.searchRun.aggregate({ where: { userId: ctx.userId, label: { startsWith: "Bulk: " }, NOT: { summary: { path: ["status"], equals: "failed_to_start" } } }, _sum: { combinations: true } });
      const priorTrials = prior._sum.combinations ?? 0;
      const row = await db.searchRun.create({
        data: {
          userId: ctx.userId, label: `Bulk: ${a.ideas.length} idea${a.ideas.length === 1 ? "" : "s"}, ${combos} combinations`, grid: a as object,
          combinations: combos, dataset: { is_end: a.is_end, ideas: a.ideas.map((i) => seriesKey(i)) },
          summary: { kind: "bulk", status: "starting", prior_trials: priorTrials, via: ctx.via },
        },
        select: { id: true },
      });
      try {
        await dispatchBulk(row.id, { run_id: row.id, ...a, prior_trials: priorTrials });
      } catch (e) {
        await db.searchRun.update({ where: { id: row.id }, data: { summary: { kind: "bulk", status: "failed_to_start", error: String((e as Error).message) } } });
        throw new ToolInputError((e as Error).message);
      }
      await db.searchRun.update({ where: { id: row.id }, data: { summary: { kind: "bulk", status: "queued", prior_trials: priorTrials, via: ctx.via } } });
      return {
        summary: `Bulk run ${row.id} started on GitHub Actions: ${combos} combinations across ${a.ideas.length} ideas, ${priorTrials} earlier bulk combinations counted as trials. Check it with get_bulk_backtest.`,
        data: { id: row.id, combinations: combos, prior_trials: priorTrials, status: "queued" },
        runId: row.id,
      };
    }
    case "get_bulk_backtest": {
      const a = parse(name, args);
      const run = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId, label: { startsWith: "Bulk: " } } });
      if (!run) throw new ToolInputError("No bulk run with that id.");
      const r = await slot(() => engine.bulkResult(run.id, a.offset ?? 0, a.limit ?? 50, a.only ?? "all"));
      if (!r) {
        const st = await bulkRunState(run.id).catch(() => null);
        const state = st ? `${st.status}${st.conclusion ? ` (${st.conclusion})` : ""}` : "not found on GitHub yet";
        return { summary: `Bulk run ${run.id} is ${state}.${st?.url ? ` Logs: ${st.url}` : ""}`, data: { id: run.id, finished: false, github: st } };
      }
      const stored = (run.summary ?? {}) as Record<string, unknown>;
      if (stored.status !== "done") {
        const looks: Record<string, number> = {};
        for (const v of r.validation) {
          if (v.series && v.out_of_sample) looks[v.series] = (await oosLook(ctx.userId, v.series, v.out_of_sample.first, v.out_of_sample.last, run.label)).looksBefore;
        }
        const { rows: _rows, ...head } = r;
        await db.searchRun.update({ where: { id: run.id }, data: { summary: storable({ kind: "bulk", status: "done", ...head, oos_looks_before: looks }) as object } });
        stored.oos_looks_before = looks;
      }
      const looks = (stored.oos_looks_before ?? {}) as Record<string, number>;
      const n = (v: number | null | undefined, d = 2) => (v == null ? "n/a" : v.toFixed(d));
      const seven7 = (m: BulkRow["in_sample"]) =>
        `trades ${m.total_trades}, win ${n(m.win_rate, 1)}%, PF ${m.profit_factor_infinite ? "inf" : n(m.profit_factor)}, Sharpe ${n(m.sharpe)}, return ${n(m.return_pct)}%, max DD ${n(m.max_drawdown_pct)}%, ${n(m.trades_per_day, 3)}/day`;
      const lines = r.rows.map((x) => `${x.i + 1}. idea ${x.idea + 1} ${JSON.stringify(x.params)} | IS ${seven7(x.in_sample)} | DSR ${n(x.dsr, 3)}${x.survived ? " | survived" : ""}`);
      const val = r.validation.map((v) =>
        v.skipped
          ? `Idea ${v.idea + 1} (${v.name}): ${v.survivors} survivors, validation skipped: ${v.skipped}`
          : `Idea ${v.idea + 1} (${v.name}): ${v.survivors} survivors validated, out of sample ${v.out_of_sample?.first} to ${v.out_of_sample?.last}${looks[v.series ?? ""] ? `. CONTAMINATED OOS: looked at ${looks[v.series ?? ""]} times before` : ""}.\n` +
            (v.rows ?? []).slice(0, 25).map((x, i) => `  ${i + 1}. ${JSON.stringify(x.params)} | IS ${seven7(x.in_sample)} | OOS ${seven7(x.out_of_sample)} | DSR ${n(x.dsr, 3)}`).join("\n"),
      );
      return {
        summary: [
          `Bulk run ${run.id}: ${r.combinations} combinations, ${r.n_trials} trials in the deflated Sharpe (${r.prior_trials} from earlier runs), in sample to ${r.is_end}. Gates (${r.gate_rule}): ${r.gates.map((g) => `${g.metric} ${g.op} ${g.value}`).join(", ") || "none"}. ${r.survivors} survived.`,
          `Discovery rows ${r.offset + 1} to ${r.offset + r.rows.length} of ${r.rows_total}${a.only === "survivors" ? " survivors" : ""}:`,
          ...lines,
          ...(val.length ? ["Validation of survivors:", ...val] : []),
        ].join("\n"),
        data: r,
        runId: run.id,
      };
    }
    case "run_python_strategy": {
      const a = needCode(parse(name, args));
      await enforceLock(ctx.userId, a);
      const before = await searchSize(ctx.userId, a);
      const passedCheck = await db.searchRun.findFirst({
        where: { userId: ctx.userId, dataset: { path: ["fingerprint", "code_sha256"], equals: sha256Hex(a.code) }, summary: { path: ["passed"], equals: true } },
        orderBy: { createdAt: "desc" },
        select: { id: true, summary: true },
      });
      if (!passedCheck)
        throw new ToolInputError("This exact code has no passed check. Call check_strategy_code with it first, fix every error, then run the same code unchanged.");
      const declared = Object.keys((await engine.codeCheck({ code: a.code })).params ?? {});
      if (declared.length) {
        const prior = a.count_prior_trials && a.is_end ? before.combinations : 0;
        const { r, combos, log } = await pythonGrid(slot, a, declared, prior);
        const isValidation = Boolean(a.is_end);
        const settings = 1 + (((passedCheck.summary as { more?: unknown[] } | null)?.more ?? []).length);
        const head = `AI written code, ${combos.length} combinations. The look ahead test covered ${settings} parameter setting${settings === 1 ? "" : "s"}, not every combination.`;
        const label = `AI code grid: ${a.symbol} ${a.timeframe}`;
        const fingerprint = makeFingerprint({ engine: r.fingerprint, code: a.code, request: a, result: r });
        const ds = dataset(a, { execution: a.execution, request: a, fingerprint, check_id: passedCheck.id, code: a.code, prior_trials: prior });
        if (isValidation) {
          const v = r as ValidateResult;
          const oos = await oosLook(ctx.userId, seriesKey(a), v.out_of_sample.first, v.out_of_sample.last, label);
          const runId = await ledger(ctx, { label, grid: { code: a.code, params: a.params }, combinations: combos.length, dataset: ds, summary: { kind: "code_grid", ...v, oos_looks_before: oos.looksBefore, log } });
          return { summary: `${head}\n${summariseValidation(v, oos, { offset: 0, limit: PAGE }, runId)}${gauge(a, before, combos.length, Boolean(prior))}`, data: { ...v, oos_looks_before: oos.looksBefore, code: a.code }, runId };
        }
        const b = r as BacktestResult;
        const runId = await ledger(ctx, { label, grid: { code: a.code, params: a.params }, combinations: combos.length, dataset: ds, summary: { kind: "code_grid", rows: b.rows, log } });
        return { summary: `${head}\n${summariseBacktest(b, { offset: 0, limit: PAGE }, runId)}${gauge(a, before, combos.length, false)}`, data: { ...b, code: a.code }, runId };
      }
      if (a.params) throw new ToolInputError("params was given but the code declares no PARAMS. Declare PARAMS = {...} in the code and read ex['params'].");
      const { bars, run, meta, score, result } = await pythonRun(slot, a);
      const label = `AI code: ${a.symbol} ${a.timeframe}`;
      const fingerprint = makeFingerprint({ engine: bars.fingerprint, code: a.code, request: a, result });
      const ds = dataset(a, { ...meta, request: a, fingerprint, check_id: passedCheck.id });
      if (!score) {
        await ledger(ctx, { label, grid: { code: a.code }, combinations: 1, dataset: ds, summary: { kind: "code", trades: 0, score: null, log: run.stdout } });
        return { summary: `Code ran on ${bars.rows} bars but produced no trades.`, data: { kind: "code_run", ...meta, score: null } };
      }
      const oos = a.is_end && score.out_of_sample ? await oosLook(ctx.userId, seriesKey(a), nextDay(a.is_end), meta.last.slice(0, 10), label) : undefined;
      const runId = await ledger(ctx, { label, grid: { code: a.code }, combinations: 1, dataset: ds, summary: { kind: "code", score, oos_looks_before: oos?.looksBefore ?? null, log: run.stdout } });
      return {
        summary: `AI written code ran on ${bars.rows} bars (${meta.first} to ${meta.last}) and made ${run.trades} trades.${runId ? ` Run id ${runId}.` : ""}\n${summariseScore(score, oos)}`,
        data: { kind: "code_run", ...meta, score, oos_looks_before: oos?.looksBefore ?? null },
        runId,
      };
    }
    case "save_strategy_code": {
      const a = parse(name, args);
      return saveCode(ctx, a.name, a.code);
    }
    case "read_strategy_code": {
      const a = parse(name, args);
      const versions = await db.strategyCode.findMany({ where: { userId: ctx.userId, name: a.name }, orderBy: { version: "desc" }, select: { version: true, sha256: true, source: true, createdAt: true, code: true } });
      if (!versions.length) throw new ToolInputError(`No saved code named ${a.name}.`);
      const v = a.version ? versions.find((x) => x.version === a.version) : versions[0];
      if (!v) throw new ToolInputError(`${a.name} has no version ${a.version}.`);
      const list = versions.map((x) => `v${x.version} ${x.createdAt.toISOString().slice(0, 16)} ${x.source} ${x.sha256.slice(0, 12)}`).join("\n");
      return { summary: `${a.name} version ${v.version}:\n${v.code}\n\nVersions:\n${list}`, data: { name: a.name, version: v.version, code: v.code, versions: versions.map(({ code: _c, ...x }) => x) } };
    }
    case "edit_strategy_code": {
      const a = parse(name, args);
      const last = await db.strategyCode.findFirst({ where: { userId: ctx.userId, name: a.name }, orderBy: { version: "desc" }, select: { code: true } });
      if (!last) throw new ToolInputError(`No saved code named ${a.name}.`);
      const n = last.code.split(a.old_string).length - 1;
      if (n !== 1) throw new ToolInputError(`old_string appears ${n} times in ${a.name}; it must appear exactly once. Include more surrounding text.`);
      const code = last.code.replace(a.old_string, () => a.new_string);
      if (code.length > 20_000) throw new ToolInputError("The edited code is longer than 20,000 characters.");
      return saveCode(ctx, a.name, code);
    }
    case "get_run_trades": {
      const a = parse(name, args);
      const r = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!r) throw new ToolInputError("No research run with that id.");
      const ds = (r.dataset ?? {}) as Record<string, unknown>;
      const stored = (r.summary ?? {}) as Record<string, unknown>;
      if ((stored.kind !== "backtest" && stored.kind !== "validation") || !ds.request)
        throw new ToolInputError("Trades are listed for template backtests and validations saved after reruns were recorded.");
      const rows = Array.isArray(stored.rows) ? (stored.rows as { params: Record<string, string | number | boolean> }[]) : [];
      const row = rows[a.combination - 1];
      if (!row) throw new ToolInputError(`That run has ${rows.length} combinations.`);
      const q = ds.request as Record<string, unknown>;
      const isEnd = stored.kind === "validation" && typeof q.is_end === "string" ? q.is_end : null;
      // A validation's trades stop at is_end: listing out of sample trades would be another look at the locked period.
      // The run reads the validation's own window, so trades match it bar for bar, and keeps the trades whose exit
      // session is on or before is_end, the same split the validation used. The deeper statistics use those trades only.
      const req = parse("run_backtest", { market: q.market, symbol: q.symbol, timeframe: q.timeframe, start: q.start, end: q.end, resample_minutes: q.resample_minutes, hours: q.hours, template: q.template, params: row.params, execution: q.execution });
      await enforceLock(ctx.userId, isEnd ? { ...req, is_end: isEnd } : req);
      const x = await slot(() => engine.deepStats(isEnd ? { ...req, is_end: isEnd } : req));
      let trades: ListedTrade[] = x.trades ?? [];
      if (isEnd) trades = trades.filter((t) => (t.session ?? t.exit_ts.slice(0, 10)) <= isEnd);
      const page = { offset: a.offset ?? 0, limit: a.limit ?? 50 };
      const stats = tradeStats(trades);
      const shown = trades.slice(page.offset, page.offset + page.limit);
      const lines = shown.map((t, i) => `${page.offset + i + 1}. ${t.side} ${t.entry_ts} @ ${t.entry} -> ${t.exit_ts} @ ${t.exit} ${t.reason} pnl ${t.pnl} mae ${t.mae ?? "n/a"} mfe ${t.mfe ?? "n/a"}`);
      const more = page.offset + shown.length < trades.length ? `\nTrades ${page.offset + 1} to ${page.offset + shown.length} of ${trades.length}; next offset ${page.offset + shown.length}.` : "";
      return {
        summary: `${r.label}, combination ${a.combination} ${JSON.stringify(row.params)}${stored.kind === "validation" ? `, in sample only (to ${isEnd})` : ""}.\n${summariseDeep(x)}\nTrade stats: ${JSON.stringify(stats)}\n${lines.join("\n")}${more}${x.total_trades > trades.length && !isEnd ? `\nThe engine lists the first 5,000 of ${x.total_trades} trades; the statistics use all of them.` : ""}`,
        data: { kind: "run_trades", label: r.label, combination: a.combination, params: row.params, in_sample_to: isEnd, metrics: x.metrics, exit_reasons: x.exit_reasons, deep: x.deep, stats, trades: shown, total: trades.length, offset: page.offset,
          // Every listed trade, for the charts in chat. The engine caps the list, so the full count goes with it.
          curve: trades.map(({ exit_ts, pnl }) => ({ exit_ts, pnl })), capital: req.execution.capital, all: x.total_trades },
      };
    }
    case "series_stats": {
      const a = parse(name, args);
      await enforceLock(ctx.userId, a);
      const r = await slot(() => engine.seriesStats(a));
      const label = `Series stats: ${a.symbol} ${a.timeframe} ${a.level}`;
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, { label, grid: { max_lag: a.max_lag, vr_lags: a.vr_lags }, combinations: 1, dataset: dataset(a, { request: a, fingerprint }), summary: { kind: "series_stats", ...r, fingerprint: undefined } });
      return { summary: summariseSeriesStats(r), data: { ...r, kind: "series_stats" }, runId };
    }
    case "get_example_code": {
      const a = parse(name, args);
      if (!a.name) return { summary: EXAMPLES.map((e) => `${e.name}: ${e.title}. ${e.about}`).join("\n"), data: EXAMPLES.map(({ code: _c, ...e }) => e) };
      const e = exampleByName(a.name);
      if (!e) throw new ToolInputError(`No example named ${a.name}. Examples: ${EXAMPLES.map((x) => x.name).join(", ")}.`);
      return { summary: `${e.title}. ${e.about}\n\n${e.code}`, data: e };
    }
    case "estimate_run": {
      const a = parse(name, args);
      const req = a.tool === "run_python_strategy" ? needCode(parse(a.tool, await resolveCode(ctx.userId, a.args))) : parse(a.tool, a.args);
      const grid = (a.tool === "run_python_strategy" ? (req as PythonArgs).params : (req as { params: Record<string, unknown> }).params) ?? {};
      const combos = Object.values(grid).reduce<number>((n, v) => n * (Array.isArray(v) ? v.length : 1), 1);
      const crypto = isCryptoMarket(req.market) ? expectedBars({ ...req, market: req.market }) : null;
      if (isCryptoMarket(req.market) && crypto === null) throw new ToolInputError("Binance data needs a start date and a timeframe of 1s (spot), 1m, 3m, 5m, 15m, 30m, 1h, 4h or 1d.");
      const storedBars = async () => {
        const { series } = await engine.lakeHoldings();
        const s = series.find((x) => x.market === req.market && x.symbol === req.symbol && x.timeframe === req.timeframe);
        if (!s) throw new ToolInputError("That series is not in the data lake.");
        if (s.rows === null || !s.first || !s.last) throw new ToolInputError("The bars of that series are not counted yet. Try again in a minute.");
        const total = s.rows;
        const t = (d?: string, f?: string) => Date.parse(d ?? f ?? "");
        const lo = Math.max(t(req.start, s.first), t(s.first)), hi = Math.min(t(req.end, s.last), t(s.last));
        const span = t(s.last) - t(s.first);
        return Math.round(span > 0 ? (total * Math.max(0, hi - lo)) / span : total);
      };
      const bars = crypto ?? (await storedBars());
      const limits: string[] = [];
      if (a.tool === "run_python_strategy") {
        if (combos > 200) limits.push(`${combos} combinations is above the code limit of 200`);
        if (bars > 200_000) limits.push(`about ${bars.toLocaleString("en-US")} bars is above the code limit of 200,000`);
      } else {
        if (combos > 500) limits.push(`${combos} combinations is above the template limit of 500`);
        if (combos * bars > 150_000_000) limits.push(`${combos} x ${bars.toLocaleString("en-US")} bars is above the engine's work limit of 150 million`);
      }
      const kind = { run_backtest: "backtest", validate_strategy: "validation", run_python_strategy: "code_grid" }[a.tool];
      const past = await db.searchRun.findMany({ where: { userId: ctx.userId, summary: { path: ["kind"], equals: kind } }, orderBy: { createdAt: "desc" }, take: 30, select: { combinations: true, dataset: true, summary: true } });
      const rates = past
        .map((p) => ({ ms: Number((p.summary as Record<string, unknown>).ms), work: p.combinations * Number((p.dataset as Record<string, unknown>).bars) }))
        .filter((p) => p.ms > 0 && p.work > 0)
        .map((p) => p.ms / p.work)
        .sort((x, y) => x - y);
      const rate = rates.length ? rates[Math.floor(rates.length / 2)] : null;
      const secs = rate ? Math.round((rate * combos * bars) / 1000) : null;
      return {
        summary: `${a.tool}: ${combos} combinations on about ${bars.toLocaleString("en-US")} bars.${limits.length ? ` Too big: ${limits.join("; ")}.` : " Fits the limits."} ${
          secs == null ? "No timing history for this kind of run yet." : `Expected about ${secs} seconds, from your last ${rates.length} runs of this kind${secs > 280 ? "; that is near the 300 second limit, so narrow it or submit it as a job" : ""}.`
        }`,
        data: { combinations: combos, bars, fits: !limits.length, limits, expected_seconds: secs, timing_runs: rates.length },
      };
    }
    case "submit_job": {
      const a = parse(name, args);
      parse(a.tool, a.args); // refuse bad arguments now, not minutes later
      const queued = await db.job.count({ where: { userId: ctx.userId, status: { in: ["queued", "running"] } } });
      if (queued >= 20) throw new ToolInputError("20 jobs are already queued or running. Wait for some to finish.");
      const job = await db.job.create({ data: { userId: ctx.userId, tool: a.tool, args: a.args as object, via: ctx.via }, select: { id: true } });
      scheduleDrain(ctx.userId, runTool);
      return { summary: `Queued ${a.tool} as job ${job.id}, ${queued} ahead of it. Read it with get_job in about a minute.`, data: { id: job.id, status: "queued", ahead: queued } };
    }
    case "get_job": {
      const a = parse(name, args);
      const j = await db.job.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!j) throw new ToolInputError("No job with that id.");
      if (j.status === "queued" || j.status === "running") scheduleDrain(ctx.userId, runTool);
      const data = { id: j.id, tool: j.tool, status: j.status, run_id: j.runId, error: j.error, created: j.createdAt, started: j.startedAt, finished: j.finishedAt };
      if (j.status === "done") return { summary: `Job ${j.id} (${j.tool}) is done.\n${j.summary ?? ""}`, data: { ...data, summary: j.summary }, runId: j.runId ?? undefined };
      if (j.status === "failed") return { summary: `Job ${j.id} (${j.tool}) failed: ${j.error}`, data };
      return { summary: `Job ${j.id} (${j.tool}) is ${j.status}. Read it again in about a minute.`, data };
    }
    case "cancel_job": {
      const a = parse(name, args);
      const r = await db.job.updateMany({ where: { id: a.id, userId: ctx.userId, status: "queued" }, data: { status: "cancelled", finishedAt: new Date() } });
      return { summary: r.count ? `Job ${a.id} cancelled.` : "That job is not queued: it has started, finished or does not exist.", data: { cancelled: r.count > 0 } };
    }
    case "set_oos_lock": {
      const a = parse(name, args);
      const series = lockSeries(a);
      const old = await db.oosLock.findUnique({ where: { userId_series: { userId: ctx.userId, series } } });
      const start = new Date(`${a.oos_start}T00:00:00Z`);
      if (!old) {
        await db.oosLock.create({ data: { userId: ctx.userId, series, oosStart: start, reason: a.reason ?? "" } });
        return { summary: `Out of sample window of ${series} locked from ${a.oos_start}. Discovery must now end before it, and validations must set is_end before it.`, data: { series, oos_start: a.oos_start } };
      }
      const was = old.oosStart.toISOString().slice(0, 10);
      if (was === a.oos_start) return { summary: `${series} is already locked from ${a.oos_start}.`, data: { series, oos_start: a.oos_start } };
      if (!a.reason) throw new ToolInputError(`${series} is locked from ${was}. Moving the lock needs a reason, and the window from ${was} will count as contaminated.`);
      const history = [...(Array.isArray(old.history) ? (old.history as unknown[]) : []), { oos_start: was, moved_at: new Date().toISOString(), reason: a.reason }];
      await db.oosLock.update({ where: { id: old.id }, data: { oosStart: start, reason: a.reason, history: history as object } });
      return {
        summary: `Lock on ${series} moved from ${was} to ${a.oos_start}. CONTAMINATED OOS: data from ${was < a.oos_start ? was : a.oos_start} on may have been seen under the old lock, so it can no longer prove a success. ${history.length} moves on record.`,
        data: { series, oos_start: a.oos_start, previous: was, moves: history.length },
      };
    }
    case "rerun_research_run": {
      const a = parse(name, args);
      const r = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!r) throw new ToolInputError("No research run with that id.");
      const ds = (r.dataset ?? {}) as Record<string, unknown>;
      const stored = (r.summary ?? {}) as Record<string, unknown>;
      const old = ds.fingerprint as RunFingerprint | undefined;
      if (!old || ds.request === undefined) throw new ToolInputError("This run was saved before reruns were recorded, so its exact request is not on file.");
      // The stored request may predate the lot size check, so it goes through it like a new one.
      ctx.sources = await checkSettings(ctx.userId, ds.request);
      let fresh: { engine?: EngineFingerprint; result: unknown; code?: string; compare: [unknown, unknown] };
      switch (stored.kind) {
        case "backtest": {
          const req = parse("run_backtest", ds.request);
          await enforceLock(ctx.userId, req);
          const x = await slot(() => engine.backtest(req));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.rows, x.rows] };
          break;
        }
        case "validation": {
          const { count_prior_trials: _c, ...req } = parse("validate_strategy", ds.request);
          await enforceLock(ctx.userId, req);
          const x = await slot(() => engine.validate({ ...req, prior_trials: Number(ds.prior_trials ?? 0) }));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.rows, x.rows] };
          break;
        }
        case "time_profile": {
          const req = parse("time_of_day_profile", ds.request);
          await enforceLock(ctx.userId, req);
          const x = await slot(() => engine.timeProfile(req));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.buckets, x.buckets] };
          break;
        }
        case "code": {
          const req = needCode(parse("run_python_strategy", ds.request));
          await enforceLock(ctx.userId, req);
          const x = await pythonRun(slot, req);
          fresh = { engine: x.bars.fingerprint, result: x.result, code: req.code, compare: [stored.score, x.score] };
          break;
        }
        case "code_grid": {
          const req = needCode(parse("run_python_strategy", ds.request));
          await enforceLock(ctx.userId, req);
          const declared = Object.keys((await engine.codeCheck({ code: req.code })).params ?? {});
          const x = await pythonGrid(slot, req, declared, Number(ds.prior_trials ?? 0));
          fresh = { engine: x.r.fingerprint, result: x.r, code: req.code, compare: [stored.rows, x.r.rows] };
          break;
        }
        case "code_check": {
          const req = needCode(parse("check_strategy_code", ds.request));
          await enforceLock(ctx.userId, req);
          const x = await codeCheck(slot, req);
          fresh = { engine: x.engineFp, result: x.check, code: req.code, compare: [stored, x.check] };
          break;
        }
        default:
          throw new ToolInputError("Reruns cover backtests, validations, time profiles, code checks, code runs and code grids.");
      }
      const now = makeFingerprint({ engine: fresh.engine, code: fresh.code, request: ds.request, result: fresh.result });
      const same = {
        data: now.data?.sha256 === old.data?.sha256, engine: now.engine_commit === old.engine_commit, web: now.web_commit === old.web_commit,
        code: now.code_sha256 === old.code_sha256, result: now.result_sha256 === old.result_sha256,
      };
      const diff = same.result ? null : diffPaths(fresh.compare[0], fresh.compare[1], { commonKeysOnly: true });
      const summary = {
        of: r.id, label: r.label, same, diff,
        old: { data: old.data?.sha256 ?? null, engine: old.engine_commit, web: old.web_commit },
        now: { data: now.data?.sha256 ?? null, engine: now.engine_commit, web: now.web_commit },
      };
      const runId = await ledger(ctx, { label: `Rerun: ${r.label}`.slice(0, 200), grid: { of: r.id }, combinations: 0, dataset: { of: r.id, fingerprint: now }, summary: { kind: "rerun", ...summary } });
      return { summary: summariseRerun(summary), data: summary, runId };
    }
    case "score_trades": {
      const a = parse(name, args);
      const r: ScoreResult = await slot(() => engine.score({ ...a, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0 }));
      return { summary: summariseScore(r) + (a.is_end ? "\nOut of sample looks are not tracked for pasted trade lists; keep your own count." : ""), data: r };
    }
    case "list_strategies": {
      const a = parse(name, args);
      const rows = await db.strategy.findMany({
        where: { userId: ctx.userId, ...(a.search ? { name: { contains: a.search, mode: "insensitive" as const } } : {}) },
        orderBy: { updatedAt: "desc" }, take: 100,
        select: { id: true, name: true, market: true, instrument: true, timeframe: true, stage: true },
      });
      return {
        summary: rows.length ? rows.map((r) => [r.id, r.name, r.market, r.instrument || "no instrument", r.timeframe || "no timeframe", r.stage].join(" | ")).join("\n") : "No saved strategies match.",
        data: rows,
      };
    }
    case "get_strategy": {
      const a = parse(name, args);
      const r = await db.strategy.findFirst({
        where: { id: a.id, userId: ctx.userId },
        select: {
          id: true, name: true, market: true, instrument: true, timeframe: true, stage: true, hypothesis: true, mechanism: true, rules: true, falsify: true, notes: true,
          backtest: true, forward: true, validation: true, daysPerYear: true,
          ledger: { orderBy: { createdAt: "desc" }, take: 10, select: { change: true, reason: true, result: true, decision: true, createdAt: true } },
        },
      });
      if (!r) throw new ToolInputError("No strategy with that id. Call list_strategies.");
      return { summary: JSON.stringify(r), data: r };
    }
    case "save_strategy": {
      const { id, ...d } = parse(name, args);
      if (id) {
        if (!Object.keys(d).length) throw new ToolInputError("Give at least one field to change.");
        const r = await db.strategy.updateMany({ where: { id, userId: ctx.userId }, data: d });
        if (r.count === 0) throw new ToolInputError("No strategy with that id. Call list_strategies.");
        return { summary: `Updated strategy ${id}: ${Object.keys(d).join(", ")}.`, data: { id, changed: Object.keys(d) } };
      }
      const { name: title, market, ...rest } = d;
      if (!title || !market) throw new ToolInputError("A new strategy needs a name and a market.");
      if ((await db.strategy.count({ where: { userId: ctx.userId } })) >= 1000) throw new ToolInputError("The registry has reached 1,000 strategies.");
      const s = await db.strategy.create({ data: { ...rest, name: title, market, userId: ctx.userId }, select: { id: true } });
      return { summary: `Saved new strategy "${title}" with id ${s.id}.`, data: { id: s.id, name: title } };
    }
    case "list_paper_books": {
      const offset = parse(name, args).offset ?? 0;
      const rows = (await books(ctx.userId)).map(({ events: _events, ...b }) => b);
      const page = rows.slice(offset, offset + 15);
      const lines = page.map(({ id, symbol, provider, strategyId, version, settings: c, state: s }) =>
        `${id} v${version} ${symbol} (${provider}) strategy ${strategyId}: qty ${s.qty}${s.qty ? ` at ${s.entry}` : ""}, pending ${s.pending ? `${s.pending.side} ${s.pending.units}` : "none"}, realised ${Math.round(s.realized * 100) / 100} ${c.currency}, max ${c.max}${s.halted ? ", HALTED" : ""}`);
      const more = offset + page.length < rows.length ? `\nBooks ${offset + 1} to ${offset + page.length} of ${rows.length}. Call again with offset ${offset + page.length} for more.` : "";
      return { summary: rows.length ? lines.join("\n") + more : "No paper books yet.", data: page };
    }
    case "create_paper_book": {
      const d = parse(name, args);
      const s = await db.strategy.findFirst({ where: { userId: ctx.userId, id: d.strategyId }, select: { market: true } });
      if (!s) throw new ToolInputError("No strategy with that id. Call list_strategies.");
      if (currencyFor(s.market) !== d.settings.currency) throw new ToolInputError(`That strategy trades in ${currencyFor(s.market)}.`);
      if (d.provider !== "Manual" && (d.provider === "ProjectX" ? s.market !== "US futures prop" : !s.market.startsWith("Indian ")))
        throw new ToolInputError("Indian feeds need an Indian strategy and ProjectX needs a US futures prop strategy.");
      if ((await db.paperBook.count({ where: { strategy: { userId: ctx.userId } } })) >= 30) throw new ToolInputError("Maximum 30 paper books.");
      const b = await db.paperBook.create({ data: { ...d, state: initial }, select: { id: true } });
      return { summary: `Created paper book ${b.id} for ${d.symbol} on the ${d.provider} feed. Simulated only.`, data: { id: b.id } };
    }
    case "paper_order": {
      const a = parse(name, args);
      try {
        const r = await applyPaper(ctx.userId, a.id, a.command, a.version);
        return { summary: `${r.event?.action ?? "Done"}. Simulated only; it fills on the next quote.`, data: r };
      } catch (e) {
        if (e instanceof PaperError) throw new ToolInputError(e.message);
        throw e;
      }
    }
    case "get_gates": {
      parse(name, args);
      const thresholds = await effectiveGates(ctx.userId);
      const rows = (await db.strategy.findMany({ where: { userId: ctx.userId }, orderBy: { updatedAt: "desc" }, take: 100, select: { id: true, name: true, stage: true, validation: true } }))
        .map((r) => ({ id: r.id, name: r.name, stage: r.stage, verdict: evaluateGates((r.validation ?? {}) as Validation, thresholds).text }));
      const set = GATES.filter((g) => thresholds[g.key] != null).map((g) => `${g.label} ${thresholds[g.key]}`);
      return { summary: `Gates: ${set.join("; ") || "no thresholds set"}.\n${rows.map((r) => `${r.name} (${r.stage}): ${r.verdict}`).join("\n") || "No saved strategies."}`, data: { thresholds, strategies: rows } };
    }
    case "set_gates": {
      const d = parse(name, args);
      if (!Object.keys(d).length) throw new ToolInputError("Give at least one threshold.");
      const before = await effectiveGates(ctx.userId);
      const gates = { ...before, ...d };
      await db.settings.upsert({ where: { userId: ctx.userId }, create: { userId: ctx.userId, gates }, update: { gates } });
      return { summary: `Gates changed from ${JSON.stringify(before)} to ${JSON.stringify(gates)}.`, data: { before, after: gates } };
    }
    case "list_rule_sets": {
      parse(name, args);
      const rows = await db.ruleSet.findMany({ where: { userId: ctx.userId }, orderBy: { name: "asc" }, select: { name: true, rules: true } });
      return { summary: rows.length ? rows.map((r) => `${r.name}: ${JSON.stringify(r.rules)}`).join("\n") : "No saved rule sets. The user adds one on the Prop sim page.", data: rows };
    }
    case "run_funded_lab": {
      const a = parse(name, args);
      const set = await db.ruleSet.findUnique({ where: { userId_name: { userId: ctx.userId, name: a.rule_set } } });
      if (!set) throw new ToolInputError(`No saved rule set named ${a.rule_set}. Call list_rule_sets.`);
      const found = await db.strategy.findMany({ where: { userId: ctx.userId, id: { in: a.lists.map((l) => l.strategy_id) } }, select: { id: true, name: true, daysPerYear: true } });
      const lists = a.lists.map((l) => {
        const s = found.find((x) => x.id === l.strategy_id);
        if (!s) throw new ToolInputError(`No strategy with id ${l.strategy_id}.`);
        return { name: s.name, contracts: l.contracts, strategyId: s.id };
      });
      const calendars = new Set(found.map((s) => s.daysPerYear));
      if (calendars.size > 1) throw new ToolInputError("Use one trading calendar per simulation.");
      const used = { n_sims: a.n_sims ?? 20_000, seed: a.seed ?? 1, block: a.block ?? 1, oos_start: a.oos_start ?? null };
      const res = await simulateFunded(ctx.userId, { lists, rules: set.rules as RulesInput, ...used, days_per_year: found[0].daysPerYear === 365 ? 365 : 252, label: a.rule_set });
      return { summary: `Prop sim with rule set ${a.rule_set}, ${JSON.stringify(used)}. Rates are percentages.\n${summariseFunded(res.runs)}`, data: res };
    }
    case "list_research_runs": {
      const a = parse(name, args);
      const rows = await db.searchRun.findMany({
        where: { userId: ctx.userId }, orderBy: { createdAt: "desc" }, take: a.limit ?? 20,
        select: { id: true, label: true, combinations: true, createdAt: true, summary: true },
      });
      const tag = (s: unknown) => {
        const o = (s ?? {}) as Record<string, unknown>;
        return [o.via, o.client].filter((x) => typeof x === "string" && x).join(", ") || "unknown";
      };
      return {
        summary: rows.length ? rows.map((r) => `${r.id} | ${r.createdAt.toISOString().slice(0, 16)} | ${r.label} | ${r.combinations} combinations | by ${tag(r.summary)}`).join("\n") : "No research runs yet.",
        data: rows.map(({ summary, ...r }) => ({ ...r, by: tag(summary) })),
      };
    }
    case "get_research_run": {
      const a = parse(name, args);
      const r = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!r) throw new ToolInputError("No research run with that id.");
      const page = { offset: a.offset ?? 0, limit: a.limit ?? 50 };
      const stored = (r.summary ?? {}) as Record<string, unknown>;
      const rows = (Array.isArray(stored.rows) ? stored.rows : Array.isArray(stored.buckets) ? stored.buckets : null) as Parameters<typeof pageStoredRows>[0] | null;
      const { rows: _rows, buckets: _buckets, ...rest } = stored;
      const head = `${r.label} (${r.createdAt.toISOString().slice(0, 16)}), ${r.combinations} combinations.\nDataset: ${JSON.stringify(r.dataset)}\nGrid: ${JSON.stringify(r.grid)}\nResult: ${JSON.stringify(rest).slice(0, 8000)}`;
      return {
        summary: rows ? `${head}\n${pageStoredRows(rows, page, r.id)}` : head,
        data: { id: r.id, label: r.label, createdAt: r.createdAt, grid: r.grid, dataset: r.dataset, summary: { ...rest, rows: rows?.slice(page.offset, page.offset + page.limit) } },
      };
    }
  }
}

function nextDay(d: string): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
