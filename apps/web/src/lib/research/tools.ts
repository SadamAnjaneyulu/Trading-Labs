import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DEFAULT_GATES, GATES, type GateThresholds, type Validation } from "@/lib/constants";
import { evaluateGates } from "@/lib/gates";
import { initial, PaperError } from "@/lib/paper";
import { applyPaper, books } from "@/lib/paperStore";
import { currencyFor } from "@/lib/propDesk";
import { simulateFunded, type RulesInput } from "@/lib/fundedRun";
import { db } from "@/lib/db";
import { BASE_COSTS, baseCostFor, withExchangeFee } from "@/lib/baseCosts";
import { theirCosts } from "@/lib/theirCosts";
import { AI_WRITTEN, aiRows, instrumentFrom, notTested, ruleRows, sourceOf, YOU_SET, type Card, type CardRow, type CardTool } from "@/lib/card";
import { cardFields, sessionFrom, SESSIONS, datesSaid, heldBackAsked, draftRule, draftSent, instrumentOf } from "@/lib/draft";
import { plainError } from "@/lib/plainError";
import { CLOSED } from "@/lib/runAccess";
import { BACKTEST_RULE, sawAfter, summariseChecks, summariseIdea, type IdeaInfo } from "@/lib/checks";
import { CRYPTO_NOTE, expectedBars, isCryptoMarket } from "@/lib/crypto";
import { engine, EngineError, type BacktestRequest, type BacktestResult, type BulkRow, type ChecksResult, type EngineFingerprint, type MlResult, type ScoreResult, type TimeProfileResult, type ValidateResult } from "@/lib/engine";
import { runPythonCondition, runPythonCheck, runPythonGrid, runPythonStrategy } from "@/lib/codeRunner";
import { bulkRunState, dispatchBulk, dispatchIdeaRun, ideaRunState } from "@/lib/bulk";
import { withEngineSlot } from "@/lib/slots";
import { inTurn } from "@/lib/turns";
import { executionSchema, isToolName, TOOL_SPECS, type ToolName } from "./specs";
import {
  summariseFunded,
  pageStoredRows, summariseBacktest, summariseCodeCheck, summariseDeep, summariseProfile, summariseRerun, summariseScore, summariseSeriesStats, summariseRelationship, summariseValidation,
  type CodeCheckSummary, type OosLookInfo,
} from "./format";
import { diffPaths, makeFingerprint, sha256Hex, type RunFingerprint } from "./fingerprint";
import { compareCut, lookaheadPassed, pickCuts, withinDay, type CutComparison } from "./lookahead";
import type { FutureTest } from "@/lib/codeRunner";
import { describeCoverage, describeOptions, INDIA_HOURS_NOTE, searchSeries } from "./coverage";
import { bulkCombinations, expandCodeGrid, gridSize } from "./grid";
import { checkExecution, type SettingSource } from "@/lib/research/executionSource";
import { checkLock, dayBefore, endInstant } from "./oosLock";
import { datasetFilters, isShare, sameMove, seriesFilters, underlying } from "./underlying";
import { barsToCsv, codeBars, type Slot } from "./bars";
import { conditionVerdict, horizonName } from "@/lib/runView";
import { CODE_BARS, defaultDates, barLimit, fillExecution, fillTemplate, oneVersion, resolveSeries, SPLIT_SHARE, STATS_DEFAULTS, withSlots, TEMPLATE_BARS, type FilledExecution, type IdeaSeries, fillStudy, missingRules, studySeries, barMinutes, INDIA_HOURS } from "./idea";
import { contradicted, describeRule, plainWords, wantsMidTarget, type Template, droppedExit, liftParams, normalHours, optionsAsked, rangeBars, setupRules, statedParams, statedSettings } from "./setups";
import { runCodeIdea, STRESS_MULTIPLE } from "./ideaCode";
import { tradeStats, type ListedTrade } from "./tradeStats";
import { EXAMPLES, exampleByName } from "./examples";
import { scheduleDrain } from "./jobs";
import { OPTION_KEYS, OPTION_LOT, optionBuyAsked, optionFields, optionRows, optionSettings, OPTION_SHOWN, lastOptionAsk, withoutCard, tradeEdit, OTHER_INDEX, type OptionSettings } from "./optionIdea";
import { ALL_SHARES_SERIES, readUniverse, startUniverse, UNIVERSE_LABEL, universeTries } from "./universe";
import { ALL_STOCKS, universeSummary } from "./universeTypes";

/**
 * Handlers for the research tool set. One code path for the in app agent, the REST API and MCP,
 * so every caller gets the same checks, the same research ledger entries and the same OOS tracking.
 */

export type ToolContext = {
  /** A test is only drafted as a card, for the user to run. Set for the in app agent. */
  draft?: boolean; userId: string; via: "agent" | "api" | "mcp" | "app"; client?: string; t0?: number; sources?: Record<string, SettingSource>;
  /** The run an edited test was changed from, kept with the new run. */
  editedFrom?: string;
  /** What the user wrote about the idea in hand (agent only). A named setup's rules are read from it. */
  words?: string;
  /** The rule in an old answer the user pasted, when their own words give none. */
  pasted?: string;
  /** The newest message, and the cards on the page it may be about. */
  latest?: string; priors?: Card[];
  /** The card being changed by hand, and the settings typed on it. */
  cardId?: string; edited?: string[];
  /** The user read these settings on a card and pressed Run, so their words are not read again. */
  confirmed?: boolean };
/** summary: plain text for a model or a terminal. data: the full JSON result. */
export type ToolResult = { summary: string; data: unknown; runId?: string };

export class ToolInputError extends Error {
  /** `say` is shown to the user in place of the message, when the message is meant for the model. */
  constructor(message: string, readonly say?: string) {
    super(message);
  }
}
const ASKING = "Not run yet: a rule was still missing.";
const RETRYING = "Not run yet: the agent filled a setting wrongly and was told to fix it.";
/** Tools whose result the user would read as their own trade. An option trade run on the index is another trade. */
const TESTS_A_RULE = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model", "start_bulk_backtest"]);
const OPTION_SELL = "Nothing ran. The user's newest option trade sells options, and the option test only buys the at the money call or put. Say plainly that selling cannot be backtested yet. Do not draft or run the buy instead.";
const NO_OPTIONS = 'Nothing ran. The user asked about an option trade. Buying the at the money call or put on a NIFTY or BANKNIFTY opening range break is tested with test_option_idea: call it. Other option trades (selling, spreads, straddles, strikes away from the money) cannot be backtested yet: say so, and if their entry and exit can be read on the index itself, offer that test and ask them to reply "test it on the index". Never run it as if it were the option trade.';
/** A result of another chat. The page offers the user a button to open it. */
export class ClosedRunError extends ToolInputError {
  constructor(readonly run: { id: string; label: string }) {
    super(CLOSED);
  }
}
export { barsToCsv };

const MAX_STORED_CHARS = 1_500_000;
const PAGE = 25;

function parse<N extends ToolName>(name: N, args: unknown): z.infer<(typeof TOOL_SPECS)[N]["input"]> {
  const r = TOOL_SPECS[name].input.safeParse(args ?? {});
  if (!r.success)
    throw new ToolInputError(
      `Invalid ${name} request: ${r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
      RETRYING,
    );
  return r.data as z.infer<(typeof TOOL_SPECS)[N]["input"]>;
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

/** Postgres refuses the NUL character in text and JSON, and one in a rule or in code output would lose the whole record. */
const noNul = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "string" ? v.replaceAll("\u0000", "") : v)));

/** Records a run. A run that cannot be recorded would not count as a try, so its result is not shown either. */
async function ledger(ctx: ToolContext, entry: { label: string; grid: unknown; combinations: number; dataset: unknown; summary: Record<string, unknown> }) {
  try {
    const row = await db.searchRun.create({
      data: noNul({
        userId: ctx.userId, label: entry.label, grid: entry.grid as object, combinations: entry.combinations,
        dataset: { ...(entry.dataset as object), ...(ctx.sources ? { sources: ctx.sources } : {}), ...(ctx.editedFrom ? { edited_from: ctx.editedFrom } : {}) }, summary: storable({ ...entry.summary, via: ctx.via, client: ctx.client ?? null, ms: ctx.t0 ? Date.now() - ctx.t0 : null }) as object,
      }),
      select: { id: true },
    });
    return row.id;
  } catch (e) {
    console.error("research ledger write failed", e);
    throw new ToolInputError("The run could not be recorded, so its result is not shown: an unrecorded run would not count as a try. Ask again.");
  }
}

/** Count earlier looks at an overlapping out of sample window on the same instrument, then log this one.
 * 5 minute and 15 minute bars are the same days and the same prices, so every bar size counts. */
async function oosLook(userId: string, series: string, first: string, last: string, label: string): Promise<OosLookInfo> {
  const f = new Date(`${first}T00:00:00Z`);
  const l = new Date(`${last}T00:00:00Z`);
  const [market, symbol] = series.split("/");
  const own = seriesFilters({ market, symbol });
  const logged = await db.oosLook.count({ where: { userId, oosFirst: { lte: l }, oosLast: { gte: f }, OR: isShare({ market, symbol }) ? [...own, { series: { startsWith: ALL_SHARES_SERIES } }] : own } });
  // A backtest or search that covered these days showed them too, though it never entered the log.
  const earlier = await db.searchRun.findMany({
    where: {
      userId,
      OR: [...datasetFilters({ market, symbol }), { label: { startsWith: "Bulk: " } }],
    },
    select: { dataset: true, summary: true, grid: true },
  });
  await db.oosLook.create({ data: { userId, series, oosFirst: f, oosLast: l, label: noNul(label).slice(0, 200) } });
  return { looksBefore: logged + sawAfter(earlier, dayBefore(first), `${market}/${symbol}`, last) };
}

/** Annual Sharpe spread when a search had fewer than two versions with a Sharpe: the value the engine uses for a single idea. */
const NO_SPREAD = 0.5;

const seriesKey = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number }) =>
  `${a.market}/${a.symbol}/${a.timeframe}${a.resample_minutes ? `@${a.resample_minutes}m` : ""}`;

/** The size of the bars tested, which may be built from smaller stored ones. */
const barSize = (a: { timeframe: string; resample_minutes?: number }) => (a.resample_minutes ? `${a.resample_minutes}m` : a.timeframe);
const lockSeries = (a: { market: string; symbol: string; timeframe: string }) => `${a.market}/${a.symbol}/${a.timeframe}`;
const instrument = (a: { market: string; symbol: string }) => `${a.market}/${a.symbol}`;

async function earliestLock(userId: string, a: { market: string; symbol: string }, series: { series: { startsWith: string } }[]) {
  // An all stocks test holds back the same days on every NSE share.
  const where = { userId, OR: isShare(a) ? [...series, { series: { startsWith: ALL_SHARES_SERIES } }] : series };
  const l = await db.oosLock.findFirst({ where, orderBy: { oosStart: "asc" }, select: { oosStart: true } });
  return l ? l.oosStart.toISOString().slice(0, 10) : null;
}

/**
 * The earliest lock on any bar size of the instrument, or of one that moves on the same prices (spot and perpetual,
 * an index and its futures): they all show the same days. Nifty, Bank Nifty and Sensex move together, so they share one,
 * and so do the US index futures.
 */
export const lockStart = (userId: string, a: { market: string; symbol: string }) => earliestLock(userId, a, sameMove(a).flatMap(seriesFilters));

/**
 * Where held back days start for a run that fixes a split. A related instrument's lock applies, but it may not push this
 * one's split later than its own first split would be: a lock set on a few months of a future would open years of spot.
 */
async function splitFrom(userId: string, a: { market: string; symbol: string }, firstSplit: () => Promise<{ hold_from: string }>) {
  const lock = await lockStart(userId, a);
  const mine = lock ? await earliestLock(userId, a, [{ series: { startsWith: `${instrument(a)}/` } }]) : null;
  if (!lock || mine) return { lock, mine: Boolean(mine), holdFrom: lock };
  const free = (await firstSplit()).hold_from;
  return { lock, mine: false, holdFrom: free < lock ? free : lock };
}

/** Refuses a run that would read a locked out of sample window outside a validation. */
async function enforceLock(userId: string, a: { market: string; symbol: string; timeframe: string; end?: string; is_end?: string }) {
  const r = checkLock(await lockStart(userId, a), a, instrument(a));
  if (!r.ok) throw new ToolInputError(r.message);
}

/**
 * For tools whose numbers cover the days after is_end. Only the user, on their own pages, may split across the lock:
 * the agent, the API and MCP stay on the days before it, and the held back days open through the gated tests alone.
 */
async function openDaysOnly(ctx: ToolContext, a: { market: string; symbol: string; timeframe: string; end?: string; is_end?: string }) {
  if (ctx.via === "app") return enforceLock(ctx.userId, a);
  const lock = await lockStart(ctx.userId, a);
  if (lock && !checkLock(lock, { end: a.end }, instrument(a)).ok)
    throw new ToolInputError(`${instrument(a)} has its days from ${lock} held back, and only the final exam opens them, which the user starts on the run page. Set end on or before ${dayBefore(lock)}; an is_end before that end still splits those days into in and out of sample.`);
}

/**
 * A search stops at the first held back bar, which the plain rule for an end date cannot see, so reading it again is
 * checked by the last day it read. Its end is fixed, so newer data cannot get in.
 */
const searchSplit = (ds: Record<string, unknown>) => ("held_end" in ds && typeof ds.to === "string" ? { is_end: ds.to } : {});

/** What followed a condition, on the in sample days only. The split is the one test_idea uses, fixed now if there is none. */
async function studyCondition(ctx: ToolContext, slot: Slot, a: z.infer<(typeof TOOL_SPECS)["study_condition"]["input"]>, found: IdeaSeries): Promise<ToolResult> {
  const maxBars = barLimit(found, CODE_BARS);
  const windowFor = (holdFrom: string | null) => {
    const auto = a.start ? {} : defaultDates(found, maxBars, holdFrom);
    return slot(() => engine.window({ ...found, start: a.start ?? auto.start, end: auto.end, share: SPLIT_SHARE, max_bars: maxBars, hold_from: holdFrom ?? undefined }));
  };
  const { mine, holdFrom } = await splitFrom(ctx.userId, found, () => windowFor(null));
  const w = await windowFor(holdFrom);
  await enforceLock(ctx.userId, { ...found, is_end: w.is_end });
  const series = { ...found, start: w.start, end: w.in_sample_end };
  const run = await runPythonCondition(a.code, barsToCsv(await codeBars(slot, series)));
  if (!run.ok) throw new EngineError(`The code failed: ${run.error}${run.trace ? `\n${run.trace}` : ""}`);
  if (!run.events.length) throw new ToolInputError("The condition never held on these bars, so there is nothing to measure. Nothing was counted.");

  const daily = barSize(found) === "1d" || (found.resample_minutes ?? 0) >= 1440;
  const horizons = a.horizons ?? (daily ? [1, 5, 10, 20] : [1, 3, 6, 12]);
  const before = await searchSize(ctx.userId, found);
  const tests = before.combinations + new Set(horizons).size + (daily ? 0 : 1);
  const r = await slot(() => engine.events({ ...series, events: run.events, horizons, to_close: true, tests }));
  if (!mine)
    await db.oosLock.create({ data: { userId: ctx.userId, series: lockSeries(found), oosStart: new Date(`${w.hold_from}T00:00:00Z`), reason: "Set by the first condition study: the newest 30% of the days" } }).catch(() => null);

  // What one buy and sell would cost, so a small move is not mistaken for money.
  const { execution } = fillExecution(found.market, found.symbol, {}, await savedInstrument(ctx.userId, found.market, found.symbol), w.first_price, false);
  const value = execution.point_value * w.first_price;
  const cost = execution.cost_per_contract / value + (2 * execution.slippage_points) / w.first_price + (2 * (execution.fee_pct ?? 0)) / 100;
  const cost_pct = Number.isFinite(cost) && cost > 0 ? cost * 100 : null;

  const { fingerprint, ...stats } = r;
  const result = { condition: a.condition, bar: barSize(found), instrument: instrument(found), cost_pct, held_back: w.held_back, ...stats };
  const runId = await ledger(ctx, {
    label: `Condition: ${a.condition} on ${found.symbol} ${barSize(found)}`.slice(0, 200), grid: { horizons: stats.rows.map((x) => x.horizon), code: a.code },
    combinations: stats.rows.length,
    dataset: dataset(series, { is_end: w.is_end, request: { ...series, condition: a.condition, code: a.code, horizons }, code: a.code, fingerprint: makeFingerprint({ engine: fingerprint, code: a.code, request: a, result: r }) }),
    summary: { kind: "events", ...result },
  });

  const n = (v: number | null, d = 3) => (v == null ? "n/a" : v.toFixed(d));
  const lines = stats.rows.map((x) =>
    `${horizonName(x.horizon)}: ${x.events} times, average ${n(x.mean_pct)}%, normal ${n(x.normal_pct)}%, extra ${n(x.excess_pct)}%, up ${n(x.up_pct, 0)}%, t ${n(x.t, 2)}, p after ${stats.tests} tries ${n(x.p_adjusted)}, halves ${n(x.first_half_pct)}% and ${n(x.second_half_pct)}%`);
  const summary = [
    `Condition "${a.condition}" on ${instrument(found)} ${barSize(found)}. In sample ${w.in_sample.first} to ${w.in_sample.last} (${w.in_sample.sessions} sessions). The days from ${w.held_back.first} are held back and were not read.`,
    `It held on ${stats.events_flagged} bars. Moves start at the next bar's open. Normal is what follows the same time into the session.`,
    ...lines,
    conditionVerdict(stats).text,
    ...(cost_pct == null ? ["No cost is known for this instrument."] : [`One buy and sell costs about ${cost_pct.toFixed(3)}%.`]),
    `Run ${runId}. This study counts as ${stats.rows.length} tries on ${instrument(found)}.`,
  ].join("\n");
  return { summary, data: result, runId };
}

/** How long a run waits for its turn when others are going, so several chats can test at the same time. */
const WAIT_MS = 90_000;

/** Only one test at a time counts tries on an instrument, or two chats would both miss the other's. */
const takeTurn = <T,>(ctx: ToolContext, a: { market: string; symbol: string }, fn: () => Promise<T>) =>
  inTurn(ctx.userId, underlying(a).toUpperCase(), (ctx.t0 ?? 0) + WAIT_MS, fn, () => new ToolInputError(`Another test on ${instrument(a)} is still running, and tests on one instrument go one after the other so each try is counted. Nothing ran for this one. Ask again when that test is done.`));
const TURN_TOOLS = new Set(["run_backtest", "validate_strategy", "time_of_day_profile", "run_python_strategy", "train_ml_model"]);

const TRIAL_KINDS = ["backtest", "validation", "code", "code_grid", "time_profile", "events", "window_study", "chat_read"];

/**
 * Everything already tried on this instrument, on any bar size: strategies, ideas, ML and bulk runs, and each time slot
 * of a time of day study, since a strategy can be built from the slot that looked strongest.
 */
async function searchSize(userId: string, a: { market: string; symbol: string }) {
  const own = await ownTries(userId, a);
  // A bulk run covers many series, so its share of this one is counted from its stored grid.
  const bulk = bulkCombinations(await db.searchRun.findMany({ where: { userId, label: { startsWith: "Bulk: " } }, select: { grid: true, summary: true } }), a);
  const all = isShare(a) ? await universeTries(userId) : 0;
  return { combinations: own.combinations + bulk.combinations + all, runs: own.runs + bulk.runs + all };
}

/** The same count without the bulk runs. */
async function ownTries(userId: string, a: { market: string; symbol: string }) {
  const r = await db.searchRun.aggregate({
    where: {
      userId,
      AND: [{ OR: datasetFilters(a) }, { OR: [...TRIAL_KINDS.map((k) => ({ summary: { path: ["kind"], equals: k } })), { summary: { path: ["is_idea"], equals: true } }, { label: { startsWith: "ML: " } }] }],
    },
    _sum: { combinations: true },
    _count: { _all: true },
  });
  return { combinations: r._sum.combinations ?? 0, runs: r._count._all };
}

/** Every earlier try on a series counts against a new result. Only the user, in the app, may look without them. */
const countsEarlier = (ctx: ToolContext, asked: boolean | undefined) => ctx.via !== "app" || asked !== false;

const gauge = (a: { market: string; symbol: string }, before: { combinations: number; runs: number }, now: number, counted: boolean) =>
  `\nSearch size on ${instrument(a)}, every bar size: ${before.combinations + now} combinations over ${before.runs + 1} runs, this one included.` +
  (counted ? " The deflated Sharpe counts all of them." : ` The deflated Sharpe in this table counts this run's ${now} only; validate_strategy counts all.`);

const dataset = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number; hours?: string; start?: string; end?: string }, extra: Record<string, unknown>) => ({
  market: a.market, symbol: a.symbol, timeframe: a.timeframe, resample_minutes: a.resample_minutes ?? null, ...(a.hours ? { hours: a.hours } : {}), start: a.start ?? null, end: a.end ?? null, ...extra,
});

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

/** Which look ahead tests a passed check has been through. A check saved under an older number is run again. */
const CHECK_TESTS = 2;

/** The checks of check_strategy_code. Reports no P&L, only trade identity. */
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
  check.within_day = run.future;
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
      return x.ok ? { params, trades: x.full.length, lookahead: x.cuts.map((c) => compareCut(x.full, c)), within_day: x.future, run_error: null } : { params, trades: 0, lookahead: [], run_error: x.error };
    }));
  }
  const clean = (c: CutComparison[], f: FutureTest | undefined, trades: number) => lookaheadPassed(c) && withinDay(f, trades).ok;
  check.passed = clean(check.lookahead, check.within_day, run.full.length) && (check.more ?? []).every((m) => !m.run_error && clean(m.lookahead, m.within_day, m.trades));
  check.tests = CHECK_TESTS;
  return { check, engineFp: bars.fingerprint };
}

/** The same thresholds the Gates page uses: the defaults until the user saves their own. */
async function effectiveGates(userId: string): Promise<GateThresholds> {
  const s = await db.settings.findUnique({ where: { userId } });
  return s ? (s.gates as GateThresholds) : DEFAULT_GATES;
}

/** Everything needed to run an idea again exactly. The dates, split and settings are the ones the first run used. */
type IdeaRequest = IdeaSeries & {
  start: string; end?: string; template?: string; code?: string; params: Record<string, unknown>; execution: FilledExecution;
  is_end: string; in_sample_end: string; lowest_price: number;
};

function runIdea(slot: Slot, q: IdeaRequest, gates: Record<string, unknown>): Promise<ChecksResult> {
  const { template, code, params, execution, is_end, in_sample_end, lowest_price, ...series } = q;
  if (code)
    return runCodeIdea(slot, { series, isEnd: is_end, inSampleEnd: in_sample_end, code, params: params as Record<string, string | number | boolean>, execution, lowestPrice: lowest_price }, gates);
  return slot(() => engine.checks({ ...series, template, params, execution, is_end, combination: 1, stress_multiple: STRESS_MULTIPLE, ...gates }));
}

/** The parameters of a stored request that is one version of a template, or null. */
export function templateVersion(request: unknown): Record<string, string | number | boolean> | null {
  const q = request as { template?: unknown; code?: unknown; is_end?: unknown; params?: Record<string, unknown> } | null | undefined;
  if (typeof q?.template !== "string" || q.code || typeof q.is_end !== "string" || !q.params) return null;
  const values = Object.values(q.params);
  return values.every((v) => ["string", "number", "boolean"].includes(typeof v)) ? (q.params as Record<string, string | number | boolean>) : null;
}

type GatedRun = {
  series: IdeaSeries & { start?: string; end?: string }; isEnd: string; label: string; grid: unknown; request: object; code?: string;
  /** Everything tried on the instrument before this version. */
  prior: number; goPast: string[]; of?: string; summary: Record<string, unknown>; done?: () => Promise<void>;
  run: (gates: Record<string, unknown>) => Promise<ChecksResult>;
};

/** Tests 1 to 5 in order on one version, then the record. The held back days stay closed: the final exam is the user's own press (exam.ts). */
async function gatedTests(ctx: ToolContext, a: GatedRun): Promise<{ result: ChecksResult; runId?: string }> {
  const r = await a.run({ rule: BACKTEST_RULE, limits: await effectiveGates(ctx.userId), prior_trials: a.prior, go_past: a.goPast, hold: true });
  await a.done?.();
  const { fingerprint: engineFp, held_back_due: _due, ...result } = r;
  const runId = await ledger(ctx, {
    label: a.label, grid: a.grid, combinations: r.combinations,
    dataset: dataset(a.series, { ...(a.of ? { of: a.of } : {}), is_end: a.isEnd, execution: r.execution, request: a.request, fingerprint: makeFingerprint({ engine: engineFp, code: a.code, request: a.request, result }) }),
    summary: { kind: "checks", ...(a.of ? { of: a.of } : {}), ...result, ...a.summary },
  });
  return { result, runId };
}

const savedInstrument = (userId: string, market: string, symbol: string) =>
  db.instrument.findFirst({
    where: { userId, market: { equals: market, mode: "insensitive" }, symbol: { equals: symbol, mode: "insensitive" } },
    select: { pointValue: true, costPerContract: true, slippagePoints: true, contracts: true, capital: true, intrabar: true },
  });

const FILLED = new Set<ToolName>(["run_backtest", "validate_strategy", "check_strategy_code", "run_python_strategy", "train_ml_model"]);
const NEEDED = ["point_value", "contracts", "cost_per_contract", "slippage_points", "intrabar", "capital"];

/** The in app agent may leave execution settings out: a trader testing an idea has not chosen capital or lots yet. */
async function fillMissing(ctx: ToolContext, name: ToolName, args: unknown): Promise<{ args: unknown; sources?: Record<string, SettingSource> }> {
  const a = (args ?? {}) as Record<string, unknown>;
  if (ctx.via !== "agent" || !FILLED.has(name) || typeof a.market !== "string" || typeof a.symbol !== "string" || typeof a.timeframe !== "string") return { args };
  const given = executionSchema.partial().safeParse(a.execution ?? {});
  if (!given.success || NEEDED.every((k) => k in given.data)) return { args };
  const text = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);
  const bar = await engine.lakeBars({ market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: text("start"), end: text("end"), hours: text("hours"), limit: 1 });
  const price = Number(bar.columns.open?.[0]);
  if (!(price > 0)) throw new ToolInputError("No bars for that market, symbol, timeframe and date range.");
  const intraday = [a.params, a.exits, a.template_params].some((p) => (p as { intraday?: unknown } | undefined)?.intraday === true);
  const { execution, sources } = fillExecution(a.market, a.symbol, given.data, await savedInstrument(ctx.userId, a.market, a.symbol), price, !intraday);
  return { args: { ...a, execution }, sources };
}

/** Refuses a wrong lot size before anything runs. Returns where each setting came from for a single series request. */
async function checkSettings(userId: string, args: unknown): Promise<Record<string, SettingSource> | undefined> {
  const a = (args ?? {}) as { ideas?: unknown };
  let sources: Record<string, SettingSource> | undefined;
  for (const item of Array.isArray(a.ideas) ? a.ideas : [a]) {
    const { market, symbol, execution } = (item ?? {}) as { market?: unknown; symbol?: unknown; execution?: unknown };
    if (typeof market !== "string" || typeof symbol !== "string" || !execution || typeof execution !== "object") continue;
    const saved = await savedInstrument(userId, market, symbol);
    const r = checkExecution(symbol, execution as Record<string, unknown>, saved);
    if ("error" in r) throw new ToolInputError(r.error);
    if (!Array.isArray(a.ideas)) sources = r.sources;
  }
  return sources;
}

/** Arguments as the tool expects them: saved code looked up, loose rule settings in place and hours with a zone. */
async function shaped(userId: string, name: string, args: unknown): Promise<unknown> {
  if (name === "check_strategy_code" || name === "run_python_strategy" || name === "test_idea") args = await resolveCode(userId, args);
  if (name === "test_idea") args = liftParams(args);
  const raw = args as { hours?: unknown; market?: unknown } | null;
  return typeof raw?.hours === "string" ? { ...raw, hours: normalHours(raw.hours, String(raw.market ?? "")) } : args;
}

/** One version of a stored run, run again from its stored request. Its trades stop at the split, so held back days stay unseen. */
async function rebuildTrades(ctx: ToolContext, slot: Slot, id: string, combination: number) {
  const r = await db.searchRun.findFirst({ where: { id: id, userId: ctx.userId } });
  if (!r) throw new ToolInputError("No research run with that id.");
  const ds = (r.dataset ?? {}) as Record<string, unknown>;
  const stored = (r.summary ?? {}) as Record<string, unknown>;
  // An idea or checks run holds one version in its request rather than a table of rows.
  const one = stored.kind === "checks" ? templateVersion(ds.request) : null;
  if ((stored.kind !== "backtest" && stored.kind !== "validation" && !one) || !ds.request)
    throw new ToolInputError("Trades are listed for template ideas, backtests and validations saved after reruns were recorded.");
  const rows = one ? [{ params: one }] : Array.isArray(stored.rows) ? (stored.rows as { params: Record<string, string | number | boolean> }[]) : [];
  const row = rows[combination - 1];
  if (!row) throw new ToolInputError(`That run has ${rows.length} combinations.`);
  const q = ds.request as Record<string, unknown>;
  // An idea's trades stop at its split for the same reason: the held back days stay with the gated tests.
  const isEnd = (stored.kind === "validation" || one) && typeof q.is_end === "string" ? q.is_end : null;
  // A validation's trades stop at is_end: listing out of sample trades would be another look at the locked period.
  // The run reads the validation's own window, so trades match it bar for bar, and keeps the trades whose exit
  // session is on or before is_end, the same split the validation used. The deeper statistics use those trades only.
  const req = parse("run_backtest", { market: q.market, symbol: q.symbol, timeframe: q.timeframe, start: q.start, end: q.end, resample_minutes: q.resample_minutes, hours: q.hours, template: q.template, params: row.params, execution: q.execution });
  await enforceLock(ctx.userId, isEnd ? { ...req, is_end: isEnd } : { ...req, ...searchSplit(ds) });
  const x = await slot(() => engine.deepStats(isEnd ? { ...req, is_end: isEnd } : req));
  let trades: ListedTrade[] = x.trades ?? [];
  if (isEnd) trades = trades.filter((t) => (t.session ?? t.exit_ts.slice(0, 10)) <= isEnd);
  const truncated = x.total_trades > (x.trades ?? []).length;
  return { r, row, isEnd, req, x, trades, truncated };
}

/** Every listed trade of one version, for the run page's table and file. */
export async function listRunTrades(userId: string, id: string, combination: number) {
  const t0 = Date.now();
  return rebuildTrades({ userId, via: "app", t0 }, (fn) => withEngineSlot(userId, fn, t0 + WAIT_MS), id, combination);
}

export async function runTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolResult> {
  if (!isToolName(name)) throw new ToolInputError(`Unknown tool ${name}`);
  ctx = { ...ctx, t0: Date.now() };
  args = await shaped(ctx.userId, name, args);
  // A drafted idea sorts out its own costs, and a card's were seen by the user.
  if (ctx.via === "agent" && !ctx.confirmed && !(ctx.draft && name === "test_idea")) args = theirCosts(args, ctx.words ?? "");
  const slot = <T,>(fn: () => Promise<T>) => withEngineSlot(ctx.userId, fn, (ctx.t0 ?? 0) + WAIT_MS);
  if (name === "run_backtest") args = await agentGrid(ctx, args);
  const filled = await fillMissing(ctx, name, args);
  args = filled.args;
  // A crypto test given no fee is charged the exchange's published one, and the run says so.
  const priced = ["run_backtest", "validate_strategy", "train_ml_model", "start_bulk_backtest", "run_python_strategy"].includes(name) ? withExchangeFee(args) : { args, added: false };
  args = priced.args;
  ctx.sources = name === "test_idea" ? undefined : await checkSettings(ctx.userId, args);
  if (filled.sources) ctx.sources = { ...ctx.sources, ...filled.sources };
  if (priced.added && ctx.sources) ctx.sources.fee_pct = "published exchange fee";

  const on = args as { market?: unknown; symbol?: unknown } | null;
  const run = () => runNamed(ctx, slot, name, args);
  const out = await (TURN_TOOLS.has(name) && typeof on?.market === "string" && typeof on.symbol === "string" ? takeTurn(ctx, { market: on.market, symbol: on.symbol }, run) : run());
  return out;
}

/** A reason is the user's or none: it must be a passage of what they wrote. One the model wrote would make a pattern look explained. */
function theirReason(reason: string, words: string) {
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return plain(reason).trim() !== "" && plain(words).includes(plain(reason));
}

const SETTINGS_SAID = /\b(lots?|point value|contracts?|qty|quantity|shares|capital|costs?|brokerage|commission|slippage|fees?|charges|taxes|intrabar|stop first|target first|rupees|rs|inr|usd|dollars?|lakhs?|crores?)\b|[$₹]/i;

/**
 * What only the user's own words can settle or refuse for test_idea: a range length, a side or holding rule the model
 * left out, and a setting that says something else. A queued job runs without the words, so this also runs on queuing.
 */
function holdToWords(words: string, a: z.infer<(typeof TOOL_SPECS)["test_idea"]["input"]>) {
  const { template } = a;
  if (!words) return;
  // Models fill in dates, a lot size or costs nobody gave, and the test then fails or runs on them. The desk works these out.
  if (!datesSaid(words)) { delete a.start; delete a.end; delete a.is_end; }
  if (!SETTINGS_SAID.test(words)) delete a.execution;
  if (a.because && !theirReason(a.because, words)) delete a.because;
  // Across all stocks an opening range breakout is judged on 5 minute closes unless the user named a candle size.
  if (ALL_STOCKS.test(a.symbol) && template === "opening_range_breakout" && !/\d+\s*-?\s*m(in(ute)?s?)?\s*(candle|bar|close|chart|time\s?frame)/i.test(words)) a.timeframe = "5m";
  if (!template) return;
  if (template === "opening_range_breakout") {
    // "A 15 minute range on 5 minute bars" is 3 bars: worked out here, so it is never asked for or miscounted.
    const range = rangeBars(words, barMinutes(a.timeframe) ?? 0);
    if (range && "error" in range) throw new ToolInputError(range.error);
    if (range) a.params = { ...a.params, range_bars: range.bars };
  }
  // What the user plainly said is applied when the model leaves it out, so it is never filled in as a default.
  const said = statedSettings(words);
  if (said.direction && a.params?.direction === undefined) a.params = { ...a.params, direction: said.direction };
  if (said.intraday !== undefined && a.overnight === undefined && a.params?.intraday === undefined) a.overnight = !said.intraday;
  const setup = setupRules(template, fillTemplate(template, a.params ?? {}, a.overnight).params, words);
  a.entry ||= setup?.entry;
  a.exit ||= setup?.exit ?? undefined;
  // Before the question of missing rules: a stop the user gave and the model left out is not missing.
  const dropped = droppedExit(a.params ?? {}, words);
  if (dropped) throw new ToolInputError(dropped, RETRYING);
  const wrong = contradicted(fillTemplate(template, a.params ?? {}, a.overnight).params, words);
  if (wrong) throw new ToolInputError(wrong, RETRYING);
}

/**
 * A target smaller than what a round trip costs cannot win. It runs only if the user typed that target, and then the
 * result says so. Returns that warning, or null.
 */
function refuseHopeless(params: Record<string, unknown>, e: { point_value: number; cost_per_contract: number; slippage_points: number }, words: string | null): string | null {
  if (params.target_type !== "points") return null;
  const costs = e.cost_per_contract / e.point_value + 2 * e.slippage_points, about = Math.round(costs * 10) / 10;
  let warning: string | null = null;
  for (const target of [params.target_value].flat().map(Number)) {
    if (target > costs) continue;
    // Null: a card shows the warning, and the user decides.
    if (words !== null && !new RegExp(`(?<![\\d.])${target}(?![\\d.])`).test(words))
      throw new ToolInputError(
        `A ${target} point target cannot win here: one round trip costs about ${about} points. Nothing ran and no try was counted. Tell the user this and ask which target they want.`,
        `Not run: a ${target} point target is smaller than the ${about} points a round trip costs.`,
      );
    warning = `A ${target} point target is smaller than the ${about} points one round trip costs, so those trades cannot make money.`;
  }
  return warning;
}

/**
 * The agent's grid, made runnable and honest, before anything is filled in: what the user did not say is dropped, India's
 * bars are built from the stored 1 minute ones, held back days stay shut and a middle band target is not swapped.
 */
async function agentGrid(ctx: ToolContext, args: unknown): Promise<unknown> {
  const a = { ...((args ?? {}) as Record<string, unknown>) };
  if (ctx.via !== "agent" || typeof a.market !== "string" || typeof a.symbol !== "string" || typeof a.timeframe !== "string") return args;
  const words = ctx.words ?? "";
  if (a.template === "band_fade" && wantsMidTarget(words) && (a.params as { target_type?: unknown } | undefined)?.target_type !== "mid")
    throw new ToolInputError("Nothing ran. The user's target is the middle of the band: set target_type to mid and target_value to 0, or ask them before changing it.");
  if (words && !datesSaid(words)) { delete a.start; delete a.end; }
  if (words && !SETTINGS_SAID.test(words)) delete a.execution;
  const found = resolveSeries(a as { market: string; symbol: string; timeframe: string }, isCryptoMarket(a.market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
  if ("error" in found) throw new ToolInputError(found.error);
  missingFacts(found, await savedInstrument(ctx.userId, found.market, found.symbol), a.execution as { point_value?: number } | undefined);
  const lock = await lockStart(ctx.userId, found);
  if (!lock)
    throw new ToolInputError(`Nothing ran. No days of ${instrument(found)} are held back yet. Call test_idea with this rule and the same lists of values: it sets the newest days aside and searches the rest.`);
  const end = typeof a.end === "string" && Date.parse(a.end) < Date.parse(lock) ? a.end : dayBefore(lock);
  return { ...a, ...found, end };
}

type Facts = { market: string; symbol: string };

/** A future the desk knows nothing about would run at point value 1 and no cost, and report numbers that mean nothing. */
const knownFacts = (found: Facts, saved: { pointValue?: number | null } | null, given: { point_value?: number } | undefined) =>
  isCryptoMarket(found.market) || /^(nse|bse)$/.test(found.market) || saved?.pointValue != null || given?.point_value != null || baseCostFor(found.symbol) !== null;
function missingFacts(found: Facts, saved: { pointValue?: number | null } | null, given: { point_value?: number } | undefined) {
  if (knownFacts(found, saved, given)) return;
  throw new ToolInputError(
    `Nothing ran. The desk has no point value or costs for ${found.symbol}. Ask the user to save the instrument on the Data page.`,
    `Not run: there is no point value or cost saved for ${found.symbol}. Save the instrument on the Data page.`,
  );
}

const money = (n: number) => `${Math.round(n * 100) / 100}`;

/** A search over several values, with every setting the engine needs: the model's, then the user's words, then none. */
function gridParams(a: { template: Template; params: Record<string, unknown>; timeframe: string; resample_minutes?: number }, words: string) {
  const said = statedParams(a.template, plainWords(words), barMinutes(barSize(a)) ?? 0).params;
  return fillTemplate(a.template, { ...said, ...a.params }).params as typeof a.params & Record<string, never>;
}

/** The card for one drafted test. Nothing is run or counted here. */
function card(ctx: ToolContext, tool: CardTool, a: object, template: Template, params: Record<string, unknown>, on: { name: string; bars: string },
  execution: { point_value: number; cost_per_contract: number; slippage_points: number; fee_pct?: number }, sources: Record<string, string | undefined>, warnings: string[] = []): ToolResult {
  const words = ctx.words ?? "";
  const row = (label: string, value: string, key: string) => ({ label, value, from: sources[key] ?? "worked out by the desk" });
  const data: Card = {
    kind: "card", id: randomUUID(), tool, args: a as Record<string, unknown>, words,
    rows: [
      { label: "Instrument", value: on.name, from: instrumentFrom(on.name.split("/").at(-1)!, words) },
      { label: "Bars", value: on.bars, from: sourceOf(on.bars, words) },
      ...ruleRows(template, params, words),
      row("Point value", money(execution.point_value), "point_value"),
      row("Cost a round trip", money(execution.cost_per_contract), "cost_per_contract"),
      ...(execution.fee_pct ? [row("Fee", `${execution.fee_pct}%`, "fee_pct")] : []),
      row("Slippage, points", execution.slippage_points ? money(execution.slippage_points) : "0.01% of price", "slippage_points"),
      { label: "Held back", value: "the newest 30% of days", from: "desk rule" },
    ],
    notTested: [...notTested(words, template, params), ...warnings],
  };
  return { summary: "A test card is on the page. Nothing has run and nothing was counted. Say that, give no numbers, and do not call the tool again.", data };
}

/** The first day of the month `months` before a day, as YYYY-MM-DD. */
export function monthsBefore(day: string, months: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/**
 * The held back days as they will be: the instrument's split when it has one, else the user's own months, else the newest
 * 30%. When the user asked for a length the split does not have, the note says so, with the reason.
 */
export function heldBackRow(lock: string | null, asked: number | null, today = new Date().toISOString().slice(0, 10)): { row: CardRow; note?: string } {
  const length = (m: number) => (m >= 12 ? `${Math.round((m / 12) * 10) / 10} years` : `${m} months`);
  if (!lock) return asked ? { row: { label: "Held back", value: `the newest ${length(asked)} of days`, from: "your words" } } : { row: { label: "Held back", value: "the newest 30% of days", from: "desk rule" } };
  const have = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lock}T00:00:00Z`)) / (30.44 * 86_400_000));
  const row = { label: "Held back", value: `${lock} to the newest day, about ${length(have)}`, from: "desk rule: one split for each instrument" };
  if (!asked || Math.abs(have - asked) <= 2) return { row };
  return { row, note: `You asked to hold back the newest ${length(asked)}. This instrument's held back days were fixed from ${lock} by its first test (about ${length(have)}), and every idea on it uses that split, so the desk kept it.` };
}

const SHOWN_SETTINGS = [["point_value", "Point value"], ["cost_per_contract", "Cost a round trip"], ["fee_pct", "Fee each fill"], ["slippage_points", "Slippage, points"]] as const;

/**
 * One idea as a card, whatever the model sent. What is blank, impossible or unknown is named on it at the setting to
 * change, and the card does not run until it is settled. Nothing is run or counted here.
 */
async function ideaCard(ctx: ToolContext, sent: unknown): Promise<ToolResult> {
  const words = plainWords(ctx.words ?? ""), pasted = ctx.pasted || undefined;
  const wanted = instrumentOf(String((sent as { symbol?: unknown } | null)?.symbol ?? ""))?.symbol;
  const prior = ctx.priors?.find((c) => c.args.symbol === wanted) ?? ctx.priors?.at(-1);
  const reading = { words, pasted, latest: ctx.latest, prior, edited: ctx.edited };
  const { args: a, problems, edited, changes } = ctx.cardId ? draftRule(sent, reading) : draftSent(sent, reading);
  const template = a.template as Template | undefined, code = typeof a.code === "string" ? a.code : undefined;
  const warnings: string[] = [];

  if (code && !template) {
    const check = await engine.codeCheck({ code });
    const say = (x: { line: number | null; message: string }) => `${x.line ? `line ${x.line}: ` : ""}${x.message}`;
    if (!check.ok) throw new ToolInputError(`The code has errors. Fix them and call test_idea again.\n${check.errors.map(say).join("\n")}`, "Nothing ran. The code the AI wrote for this rule has errors.");
    warnings.push(AI_WRITTEN, ...check.warnings.map(say));
    const one = oneVersion(check.params ?? {}, a.params);
    if ("error" in one) throw new ToolInputError(one.error, "Nothing ran. The settings the AI gave do not fit the code it wrote.");
    a.params = one.params;
  }

  // What stops the card from being read at all. A value waiting to be confirmed is read like any other.
  const broken = () => problems.filter((p) => !p.confirm);
  let found: Facts & { timeframe: string; resample_minutes?: number } | null = null;
  if (!broken().some((p) => p.field === "instrument" || p.field === "timeframe")) {
    const at = a as unknown as { market: string; symbol: string; timeframe: string; hours?: string };
    const r = resolveSeries(at, isCryptoMarket(at.market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
    if ("error" in r) problems.push({ field: /bar size|cannot be built/.test(r.error) ? "timeframe" : "instrument", text: plainError(r.error) });
    else {
      found = r;
      Object.assign(a, { market: r.market, symbol: r.symbol });
    }
  }

  const saved = found ? await savedInstrument(ctx.userId, found.market, found.symbol) : null;
  const given = (a.execution ?? {}) as Partial<FilledExecution>;
  let costs: Partial<FilledExecution> = given, sources: Record<string, string | undefined> = {};
  if (found) {
    if (!knownFacts(found, saved, given)) problems.push({ field: "execution.point_value", text: `The desk has no point value or cost for ${found.symbol}. Fill them in here.` });
    else {
      const wrong = checkExecution(found.symbol, given, saved);
      if ("error" in wrong) problems.push({ field: "execution.point_value", text: plainError(wrong.error) });
      const filled = fillExecution(found.market, found.symbol, given, saved, 0, a.overnight === undefined ? true : a.overnight === true);
      costs = filled.execution;
      sources = filled.sources;
      const hopeless = template ? refuseHopeless(a.params, filled.execution, null) : null;
      if (hopeless) warnings.push(hopeless);
    }
  }
  for (const k of edited) if (k.startsWith("execution.")) sources[k.slice(10)] = YOU_SET;
  for (const [k, from] of Object.entries(sources)) if (from === "given in the request") sources[k] = "your words";
  if (template && !broken().length) Object.assign(a, describeRule(template, a.params));
  if (!broken().length) {
    const whole = TOOL_SPECS.test_idea.input.safeParse(a);
    for (const i of whole.success ? [] : whole.error.issues.slice(0, 3)) problems.push({ field: i.path.join("."), text: `${i.path.map(String).at(-1)?.replaceAll("_", " ") ?? "A setting"}: ${i.message}` });
  }

  const from = { pasted, edited };
  // Only what the card shows: a run checks the lock itself.
  const held = heldBackRow(found ? await lockStart(ctx.userId, found).catch(() => null) : null, heldBackAsked(`${words}\n${pasted ?? ""}`));
  const bars = found ? barSize(found) : String(a.timeframe);
  const said = `${words}\n${pasted ?? ""}`;
  // "A 15 minute range" on 5 minute bars is 3 bars: worked out from the words, so it is theirs.
  const worked = template ? (statedParams(template, said, barMinutes(String(a.timeframe)) ?? 0).params.range_bars as number | undefined) : undefined;
  const missing = (field: string) => broken().some((p) => p.field.startsWith(field));
  const rows: CardRow[] = [
    { label: "Instrument", value: found ? instrument(found) : String(a.symbol || "blank"), from: a.symbol ? instrumentFrom(String(a.symbol), words, from) : "blank" },
    { label: "Bars", value: String(a.timeframe || "blank"), from: !a.timeframe ? "blank" : edited.includes("timeframe") ? YOU_SET : sourceOf(bars.match(/^\d+/) ? bars : String(a.timeframe), words, from) },
    ...(template ? missing("params.") ? [{ label: "Rule", value: cardFields(a).find((f) => f.key === "template")!.options!.find(([k]) => k === template)![1], from: "not complete" }] : ruleRows(template, a.params, words, { ...from, worked })
      : code ? aiRows({ entry: a.entry, exit: a.exit, ...a.params }).rows : [{ label: "Rule", value: "blank", from: "blank" }]),
    ...SHOWN_SETTINGS.filter(([k]) => costs[k] !== undefined && (k !== "fee_pct" || costs[k])).map(([k, label]) => ({
      label, value: k === "slippage_points" && !costs[k] && sources[k] === "default" ? "0.01% of price" : `${money(costs[k]!)}${k === "fee_pct" ? "%" : ""}`, from: sources[k] ?? "worked out by the desk" })),
    ...(cardFields(a).some((f) => f.key === "hours") ? [{ label: "Session", value: SESSIONS.find(([v]) => v === String(a.hours ?? ""))?.[1] ?? String(a.hours), from: edited.includes("hours") ? YOU_SET : sessionFrom(String(a.hours ?? ""), said) }] : []),
    { label: "Days", value: a.start || a.end ? `${a.start ?? "the first stored day"} to ${a.end ?? "the newest"}` : "all stored days", from: a.start || a.end ? "worked out from your words" : "desk rule" },
    held.row,
  ];
  if (held.note) warnings.push(held.note);
  const data: Card = {
    kind: "card", id: ctx.cardId ?? randomUUID(), tool: "test_idea", args: a, words, rows,
    notTested: [...(template ? notTested(said, template, a.params) : []), ...warnings], fields: cardFields(a, costs as Record<string, unknown>), problems, edited, changes,
    ...(pasted ? { pasted } : {}), ...(code ? { code } : {}),
  };
  return { summary: problems.length ? "A test card with blanks is on the page for the user to fill. Nothing has run." : "A test card is on the page. Nothing has run and nothing was counted. Say that, give no numbers, and do not call the tool again.", data };
}

/** The option settings the model sent, flat or as a card keeps them under params. Only a hand edit of the card is kept from them. */
const optionArgs = (args: unknown) => {
  const a = (args ?? {}) as Record<string, unknown>;
  // A card keeps every setting under params, where a hand edit lands, so those win over the copy beside them.
  return { ...Object.fromEntries(Object.entries(a).filter(([k]) => k !== "params")), ...((a.params ?? {}) as Record<string, unknown>) };
};

/** An option buy as a card. Its settings come from the user's words and hand edits; the rest are desk defaults, named so. */
async function optionCard(ctx: ToolContext, sent: unknown): Promise<ToolResult> {
  const words = plainWords(`${ctx.pasted ?? ""}\n${ctx.words ?? ""}`);
  const given = optionArgs(sent), edited = new Set(ctx.edited ?? []);
  const hand = Object.fromEntries(OPTION_KEYS.filter((k) => edited.has(`params.${k}`)).map((k) => [k, given[k]]));
  if (edited.has("params.underlying")) Object.assign(hand, { underlying: given.underlying });
  const { settings, from, missing } = optionSettings(words, hand);
  const lock = await lockStart(ctx.userId, { market: "nse", symbol: settings.underlying });
  const held = heldBackRow(lock, heldBackAsked(words));
  const problems = missing.filter((m) => !(m === "the target" && edited.has("params.target_r")) && !(m === "how long the opening range is" && edited.has("params.range_minutes")))
    .map((m) => m === OTHER_INDEX ? { field: "params.underlying", text: `The Index must be ${OTHER_INDEX}.` }
      : { field: m === "the target" ? "params.target_r" : "params.range_minutes", text: `Your words do not give ${m}.` });
  if (settings.range_minutes && settings.signal_minutes && settings.range_minutes % settings.signal_minutes)
    problems.push({ field: "params.signal_minutes", text: "The break bars must divide the opening range." });
  // The sale must come after the range is built and by the 15:25 square off, or no trade could be held.
  const sold = /^(\d\d):(\d\d)$/.exec(String(settings.exit_time ?? ""));
  const soldAt = sold ? Number(sold[1]) * 60 + Number(sold[2]) : NaN;
  if (sold && (soldAt > 15 * 60 + 25 || soldAt <= 9 * 60 + 15 + (Number(settings.range_minutes) || 0)))
    problems.push({ field: "params.exit_time", text: "The sale must be after the opening range ends and by the 15:25 square off." });
  // Every setting must be one the test can read, or the card would show Run and then fail.
  const checked = TOOL_SPECS.test_option_idea.input.safeParse(optionArgs({ underlying: settings.underlying, params: settings }));
  if (!checked.success)
    for (const issue of checked.error.issues) {
      const k = String(issue.path[0] ?? "") as keyof OptionSettings;
      const field = `params.${k}`;
      if (!OPTION_SHOWN[k] || problems.some((p) => p.field === field)) continue;
      problems.push({ field, text: `${OPTION_SHOWN[k]} needs a value the test can use.` });
    }
  // The same rule run again gives the same numbers: the card says so before Run, so a repeat is never taken for a new test.
  const before = checked.success && lock ? await (async () => db.searchRun.findFirst({
    where: { userId: ctx.userId, label: { startsWith: "Option test: " }, grid: { equals: { ...checked.data, lot: OPTION_LOT[settings.underlying], held_back_from: lock, read_held_back: false } } },
    orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true },
  }))().catch(() => null) : null;
  const ranBefore = before ? [{ label: "Ran before", value: `these exact settings ran as run ${before.id} on ${before.createdAt.toISOString().slice(0, 10)}, so running them again gives the same result`, from: "the desk's run list" }] : [];
  const unasked = Object.entries(from).filter(([, f]) => f.startsWith("filled")).map(([k]) => k.replaceAll("_", " "));
  const data: Card = {
    kind: "card", id: ctx.cardId ?? randomUUID(), tool: "test_option_idea", args: { underlying: settings.underlying, params: settings }, words: ctx.words ?? "",
    rows: [...optionRows(settings, from), held.row, ...ranBefore],
    // A pasted card's own labels, such as Gap and On an expiry day, are not conditions the user asked for.
    // Words typed into the pasted Trade or Stop row are never read as settings, so each is named as not tested.
    notTested: [...notTested(withoutCard(words), "opening_range_breakout", { gap_filter: settings.gap_filter }),
      ...(tradeEdit(words) ? tradeEdit(words).split("\n").map((e) => `Not tested, from the card's Trade or Stop row: "${e}". The test buys one lot of the at the money option and stops at the other side of the range.`) : []), ...(held.note ? [held.note] : []), ...(unasked.length ? [`Not in your words, so the desk filled in: ${unasked.join(", ")}. Change any on the card before you run.`] : [])],
    fields: optionFields(settings), problems, edited: [...edited], changes: [],
    ...(ctx.pasted ? { pasted: ctx.pasted } : {}),
  };
  return { summary: problems.length ? "A test card with blanks is on the page for the user to fill. Nothing has run." : "A test card is on the page. Nothing has run and nothing was counted. Say that, give no numbers, and do not call the tool again.", data };
}

const part = (p: { first?: string; last?: string; sessions: number; metrics: Record<string, number | null | boolean | undefined> | null; exit_reasons?: Record<string, number>; skipped?: Record<string, number> }) => {
  const n = (v: unknown, d = 2) => (typeof v === "number" ? v.toFixed(d) : "n/a");
  const m = p.metrics ?? {};
  return [
    `${p.first ?? "?"} to ${p.last ?? "?"}, ${p.sessions} sessions.`,
    "| Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day |", "|---|---|---|---|---|---|---|",
    `| ${m.total_trades ?? 0} | ${n(m.win_rate, 1)}% | ${m.profit_factor_infinite ? "no losses" : n(m.profit_factor)} | ${n(m.sharpe)} | ${n(m.return_pct)}% | ${n(m.max_drawdown_pct)}% | ${n(m.trades_per_day, 3)} |`,
    `Exits: ${Object.entries(p.exit_reasons ?? {}).map(([k, v]) => `${k.replaceAll("_", " ")} ${v}`).join(", ") || "none"}.${Object.keys(p.skipped ?? {}).length ? ` Days skipped: ${Object.entries(p.skipped ?? {}).map(([k, v]) => `${k} ${v}`).join(", ")}.` : ""}`,
  ].join("\n");
};

/** Tools whose rule or search is the model's own making. */
const AI_MADE = new Set<ToolName>(["run_python_strategy", "train_ml_model", "start_bulk_backtest"]);

function aiCard(ctx: ToolContext, tool: CardTool, args: object, warnings: string[] = []): ToolResult {
  const data: Card = { kind: "card", id: randomUUID(), tool, args: args as Record<string, unknown>, words: ctx.words ?? "", ...aiRows(args as Record<string, unknown>), notTested: [AI_WRITTEN, ...warnings] };
  return { summary: "A card with the rule is on the page. Nothing has run and nothing was counted. Say that, give no numbers, and do not call the tool again.", data };
}

async function runNamed(ctx: ToolContext, slot: Slot, name: ToolName, args: unknown): Promise<ToolResult> {
  const asked = name === "submit_job" ? String((args as { tool?: unknown } | null)?.tool) : name;
  if (ctx.via === "agent" && TESTS_A_RULE.has(asked) && optionsAsked(ctx.words ?? ""))
    throw new ToolInputError(NO_OPTIONS, optionBuyAsked(ctx.words ?? "") ? "Not run yet: this is an option buy, which the option test runs." : "Not run: only buying the at the money call or put on an opening range break can be backtested on options so far.");
  // A later ask to sell options is not the buy the option test runs: drafting a buy then would test the old idea again.
  if (ctx.via === "agent" && name === "test_option_idea" && lastOptionAsk(`${ctx.pasted ?? ""}\n${ctx.words ?? ""}`) === "sell")
    throw new ToolInputError(OPTION_SELL, "Not run: selling options cannot be backtested yet. Only buying the at the money call or put on an opening range break can.");
  if (ctx.draft && name === "test_option_idea") return optionCard(ctx, args);
  if (ctx.draft && name === "test_idea" && !ALL_STOCKS.test(String((args as { symbol?: unknown } | null)?.symbol ?? ""))) return ideaCard(ctx, args);
  if (ctx.draft && AI_MADE.has(name)) return aiCard(ctx, name as CardTool, parse(name, args));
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
        ? `\n\nPublished base costs for instruments not saved, per contract. ${ctx.via === "agent" ? "Use one when the user gave no cost, and list it as an assumption." : "Suggestions: use one only after the user confirms it, and say slippage is an assumption."}\n${published.map(([k, b]) => `${k}: point value ${b.pointValue}, round trip cost ${b.costPerContract} ${b.currency}, slippage ${b.slippagePoints} points, ${b.timezone}`).join("\n")}${ctx.via === "agent" ? "" : "\nStill the user's own choice: contracts, capital, intrabar rule."}`
        : "";
      return { summary: (rows.length ? JSON.stringify(rows) : ctx.via === "agent" ? "No instrument is saved yet. Leave execution settings out: the desk fills them in." : "No instrument is saved yet. Ask the user for the execution settings a backtest needs.") + base, data: rows };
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
      if (ctx.draft) { const params = gridParams(a, ctx.words ?? ""); return card(ctx, name, { ...a, params }, a.template, params, { name: `${a.market}/${a.symbol}`, bars: barSize(a) }, a.execution, ctx.sources ?? {}); }
      const hopeless = ctx.via === "agent" && a.execution && !isCryptoMarket(a.market) ? refuseHopeless(a.params as Record<string, unknown>, a.execution, ctx.words ?? "") : null;
      await enforceLock(ctx.userId, a);
      const before = await searchSize(ctx.userId, a);
      const r: BacktestResult = await slot(() => engine.backtest(a));
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, {
        label: `Backtest: ${a.template} on ${a.symbol} ${a.timeframe}`, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { from: r.first_session, to: r.last_session, bars: r.bars, execution: r.execution, request: a, fingerprint }),
        summary: { kind: "backtest", template: a.template, rows: r.rows },
      });
      const summary = summariseBacktest(r, { offset: 0, limit: PAGE }, runId) + gauge(a, before, r.combinations, false);
      return { summary: hopeless ? `${summary}\n${hopeless}` : summary, data: hopeless ? { ...r, warnings: [hopeless] } : r, runId };
    }
    case "validate_strategy": {
      const { count_prior_trials, ...a } = parse(name, args);
      if (ctx.draft) { const params = gridParams(a, ctx.words ?? ""); return card(ctx, name, { ...a, count_prior_trials, params }, a.template, params, { name: `${a.market}/${a.symbol}`, bars: barSize(a) }, a.execution, ctx.sources ?? {}); }
      await openDaysOnly(ctx, a);
      const before = await searchSize(ctx.userId, a);
      const counted = countsEarlier(ctx, count_prior_trials);
      const prior = counted ? before.combinations : 0;
      const r: ValidateResult = await slot(() => engine.validate({ ...a, prior_trials: prior }));
      const label = `Validation: ${a.template} on ${a.symbol} ${a.timeframe}`;
      const oos = await oosLook(ctx.userId, seriesKey(a), r.out_of_sample.first, r.out_of_sample.last, label);
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, {
        label, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { is_end: a.is_end, in_sample: r.in_sample, out_of_sample: r.out_of_sample, execution: r.execution, bars: r.bars, request: { ...a, count_prior_trials }, prior_trials: prior, fingerprint }),
        summary: { kind: "validation", ...r, oos_looks_before: oos.looksBefore },
      });
      return { summary: summariseValidation(r, oos, { offset: 0, limit: PAGE }, runId) + gauge(a, before, r.combinations, counted), data: { ...r, oos_looks_before: oos.looksBefore }, runId };
    }
    case "test_idea": {
      const a = parse(name, args);
      const { template, code } = a;
      const words = ctx.via === "agent" ? (ctx.words ?? "") : "";
      if (!ctx.confirmed) holdToWords(words, a);
      const missing = missingRules(a);
      if (ctx.via === "agent" && !ctx.confirmed && missing) throw new ToolInputError(missing, ASKING);
      if (Boolean(template) === Boolean(code)) throw new ToolInputError("Give a template with its params, or code. One of the two.", RETRYING);
      // Only the user's own Edit page searches a range here. It reads the days before the held back ones and nothing else.
      const versions = gridSize(a.params ?? {}), search = versions > 1 && ctx.via === "app";
      if (search && versions > (code ? 200 : 500)) throw new ToolInputError(`That is ${versions} versions. One search here takes up to ${code ? 200 : 500}. Use fewer values, or ask the agent for a bulk run.`);
      if (versions > 1 && !search)
        throw new ToolInputError(`test_idea takes one version, and these params make ${versions}. Give one value each. To search a range, use run_backtest, let the user pick a version, then run_checks.`, "Not run: one test takes one value for each setting, not a range.");
      let params = a.params ?? {}, warnings: string[] = [];
      if (code) {
        const check = await engine.codeCheck({ code });
        const say = (x: { line: number | null; message: string }) => `${x.line ? `line ${x.line}: ` : ""}${x.message}`;
        if (!check.ok) throw new ToolInputError(`The code has errors. Fix them and call test_idea again.\n${check.errors.map(say).join("\n")}`, "Not run yet: the code the agent wrote had errors and it was told to fix them.");
        warnings = check.warnings.map(say);
        const one = oneVersion(check.params ?? {}, params);
        if ("error" in one) throw new ToolInputError(one.error, RETRYING);
        params = one.params as typeof params;
      }
      let filled: string[] = [];
      if (template) {
        const whole = fillTemplate(template, params, a.overnight);
        ({ filled } = whole);
        params = whole.params as typeof params;
      }
      if (ALL_STOCKS.test(a.symbol)) {
        const p = params as Record<string, unknown>, bar = barMinutes(a.timeframe);
        if (a.market.toLowerCase() !== "nse" || template !== "opening_range_breakout" || p.stop_type !== "range" || p.target_type !== "r" || p.intraday !== true || !bar || bar > 60 || typeof p.range_bars !== "number" || p.range_bars * bar > 180 || (p.gap_filter ?? "none") !== "none")
          throw new ToolInputError("Testing all stocks works for one rule so far: the opening range breakout on NSE, stop at the other side of the range, target a multiple of that risk, closed the same day. Other rules run on one instrument.");
        // Dates, code and cost settings are not carried to the runners, so they are refused rather than dropped.
        const dropped = [a.start && "a start date", a.end && "an end date", a.is_end && "your own in sample split", code && "code", a.execution && Object.keys(a.execution).length > 0 && "your own cost or size settings", a.hours && a.hours !== INDIA_HOURS && "other trading hours"].filter(Boolean);
        if (dropped.length)
          throw new ToolInputError(`The all stocks test cannot take ${dropped.join(", ")} yet: it uses every stored day, holds back the newest 30% and applies the published intraday charges. Nothing ran. Ask whether to run it that way.`);
        const rule = { bar_minutes: bar, range_minutes: p.range_bars * bar, direction: p.direction as "long" | "short" | "both", target_r: Number(p.target_value) };
        if (ctx.draft) return card(ctx, name, { ...a, params }, template, p, { name: "every stored NSE stock", bars: a.timeframe }, { point_value: 1, cost_per_contract: 0, slippage_points: 0 }, { cost_per_contract: "published intraday charges" });
        const run = await startUniverse(ctx.userId, ctx.via, rule).catch((e: Error) => { throw new ToolInputError(e.message); });
        return {
          summary: `${run.running ? "This test is already running" : "Started the test on every stored NSE stock"} (run ${run.id}, ${run.prior} earlier tries counted). No result yet. It takes about 15 to 30 minutes; the run page shows progress and then in sample results by sector; held back results stay closed until the user opens them there. Say that, and give no numbers.`,
          data: { kind: "universe", id: run.id, state: "Running. It takes about 15 to 30 minutes." },
          runId: run.id,
        };
      }
      const found = resolveSeries(a, isCryptoMarket(a.market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
      if ("error" in found) throw new ToolInputError(found.error);
      if (ctx.via === "agent") {
        const saved = await savedInstrument(ctx.userId, found.market, found.symbol);
        missingFacts(found, saved, a.execution);
      }
      return takeTurn(ctx, found, async () => {
        // "Keep the newest 2 years for out of sample" sets the split when the instrument has none yet. One that is set stays,
        // so every idea on the instrument is judged on the same unseen days; the card says so.
        const months = words && !a.is_end ? heldBackAsked(words) : null;
        if (months && !(await lockStart(ctx.userId, found))) {
          const last = (await engine.lakeHoldings()).series.find((x) => x.market === found.market && x.symbol === found.symbol && x.timeframe === found.timeframe)?.last;
          if (last) a.is_end = dayBefore(monthsBefore(last.slice(0, 10), months));
        }
        if (a.is_end) await enforceLock(ctx.userId, { ...found, is_end: a.is_end });
        const maxBars = barLimit(found, code ? CODE_BARS : TEMPLATE_BARS);
        const windowFor = async (from: string | null) => {
          const auto = a.start ? {} : defaultDates(found, maxBars, from, a.end ? Date.parse(a.end) : undefined);
          return { auto, ...(await slot(() => engine.window({ ...found, start: a.start ?? auto.start, end: a.end ?? auto.end, share: SPLIT_SHARE, max_bars: maxBars, hold_from: from ?? undefined }))) };
        };
        const split = await splitFrom(ctx.userId, found, () => windowFor(a.is_end ? nextDay(a.is_end) : null));
        const lock = split.lock;
        const { auto, ...w } = await windowFor(a.is_end ? nextDay(a.is_end) : split.holdFrom);

        // No end from the plan means it kept every day it was shown, which may already stop at the end asked for.
        const end = w.end ?? a.end ?? auto.end;

        const saved = await savedInstrument(ctx.userId, found.market, found.symbol);
        const wrongLot = checkExecution(found.symbol, a.execution ?? {}, saved);
        if ("error" in wrongLot) throw new ToolInputError(wrongLot.error);
        // The clock of a time of day rule is the exchange's own.
      if (template === "time_slot" && !(params as Record<string, unknown>).tz) {
        const tz = isCryptoMarket(found.market) ? "UTC" : /^(nse|bse)$/.test(found.market) ? "Asia/Kolkata" : null;
        if (!tz) throw new ToolInputError(`Give params.tz, the time zone entry_time is read in for ${found.market}.`, RETRYING);
        params = { ...params, tz } as typeof params;
      }
      const { execution, sources } = fillExecution(found.market, found.symbol, a.execution ?? {}, saved, w.first_price, a.overnight ?? !(template && params.intraday === true));
        ctx.sources = sources;
        const hopeless = ctx.via === "agent" ? refuseHopeless(params as Record<string, unknown>, execution, ctx.confirmed ? null : words) : null;
        if (hopeless) warnings = [...warnings, hopeless];

        const request: IdeaRequest = {
          ...found, start: w.start, ...(end ? { end } : {}), ...(template ? { template } : { code }), params, execution,
          is_end: w.is_end, in_sample_end: w.in_sample_end, lowest_price: w.lowest_price,
        };
        const before = await searchSize(ctx.userId, found);
        const idea = {
          instrument: instrument(found), bars: found.resample_minutes ? `${found.resample_minutes}m built from ${found.timeframe}` : found.timeframe, hours: found.hours ?? null,
          rule: { name: template ?? "own rule", params, filled }, window: w, new_split: !lock || w.hold_from < lock, tries: before.combinations + 1, warnings, ...(a.is_end && lock && w.held_back.first < lock ? { own_split: lock } : {}),
          ...(a.entry && a.exit ? { said: { entry: a.entry, exit: a.exit } } : {}),
          ...(a.because ? { because: a.because } : {}),
          settings: Object.entries(sources).map(([k, from]) => ({ name: k, value: execution[k as keyof FilledExecution], from })),
        };
        const on = `${template ?? "own rule"} on ${found.symbol} ${barSize(found)}`;
        // The split comes from dates alone, so fixing it now or before the run is the same. Ideas that come later share it.
        const fixSplit = async () => {
          if (!split.mine)
            await db.oosLock.create({ data: { userId: ctx.userId, series: lockSeries(found), oosStart: new Date(`${w.hold_from}T00:00:00Z`), reason: a.is_end ? "Split given with the first idea" : "Set by the first idea: the newest 30% of the days" } }).catch(() => null);
        };
        if (search) {
          const { is_end: _is, in_sample_end: _in, lowest_price: _low, template: _t, code: _c, ...rest } = request;
          const req = { ...rest, end: w.in_sample_end };
          const grid = code
            ? await pythonGrid(slot, { ...req, code } as PythonArgs, Object.keys(params))
            : { r: await slot(() => engine.backtest({ ...req, template: template!, params: params as BacktestRequest["params"] })), log: undefined };
          const r = grid.r as BacktestResult;
          await fixSplit();
          const stored = { ...req, ...(code ? { code, n_trials: versions } : { template }) };
          const runId = await ledger(ctx, {
            label: `Search: ${on}`, grid: { params, ...(code ? { code } : {}) }, combinations: r.combinations,
            dataset: dataset(req, {
              from: r.first_session, to: r.last_session, bars: r.bars, execution: r.execution, request: stored, ...(code ? { code } : {}), held_end: end ?? null,
              fingerprint: makeFingerprint({ engine: r.fingerprint, code, request: stored, result: r }),
            }),
            summary: code ? { kind: "code_grid", rows: r.rows, log: grid.log } : { kind: "backtest", template, rows: r.rows },
          });
          return { summary: summariseBacktest(r, { offset: 0, limit: PAGE }, runId) + gauge(found, before, r.combinations, false), data: r, runId };
        }
        const label = `Idea: ${on}`;
        const out = await gatedTests(ctx, {
          series: request, isEnd: w.is_end, label, grid: { template: template ?? null, params, ...(code ? { code } : {}) }, request, code, prior: before.combinations, goPast: [],
          summary: { is_idea: true, idea }, run: (gates) => runIdea(slot, request, gates),
          done: fixSplit,
        });
        return { summary: `${summariseIdea(idea)}\n${summariseChecks(out.result, out.runId)}`, data: { ...out.result, idea, ...(code ? { code } : {}) }, runId: out.runId };
      });
    }
    case "run_checks": {
      const a = parse(name, args);
      // Seeing the held back days cannot be undone, so only the user's own press on the run page does it, after every other step.
      if (a.go_past?.includes("held_back"))
        throw new ToolInputError("Only the user can start the final exam: the run page does it, once steps 1 to 5 have run.");
      const find = (id: string) => db.searchRun.findFirst({ where: { id, userId: ctx.userId } });
      let src = await find(a.id);
      const goPast = [...(a.go_past ?? [])];
      // A run that already went past a step carries on from there, with the version, the split and the steps it used.
      const of = (src?.dataset as { of?: string } | null)?.of;
      if (src && of && (src.summary as { kind?: string } | null)?.kind === "checks") {
        const last = src.grid as { combination?: number; is_end?: string } | null;
        a.combination ??= last?.combination;
        a.is_end ??= last?.is_end;
        for (const step of (src.summary as { go_past?: typeof goPast }).go_past ?? [])
          if (step !== "held_back" && !goPast.includes(step)) goPast.push(step);
        src = await find(of);
      }
      if (!src) throw new ToolInputError("No research run with that id.");
      const from = (src.summary ?? {}) as { kind?: string; rows?: unknown[]; is_idea?: boolean; idea?: IdeaInfo };
      const ds = (src.dataset ?? {}) as { request?: unknown; to?: string; is_end?: string; held_end?: string | null; sources?: Record<string, SettingSource> };
      if (from.is_idea) {
        // The same idea again, on the same days, past the step that stopped it. It is not a new try.
        const request = ds.request as IdeaRequest;
        if (a.is_end && a.is_end !== request.is_end) throw new ToolInputError(`This idea was split at ${request.is_end}, and the split stays.`);
        ctx.sources = ds.sources;
        await enforceLock(ctx.userId, request);
        const before = await searchSize(ctx.userId, request);
        const idea = from.idea && { ...from.idea, new_split: false, tries: Math.max(1, before.combinations) };
        const out = await takeTurn(ctx, request, () => gatedTests(ctx, {
          series: request, isEnd: request.is_end, label: src.label.replace(/^Idea/, "Checks"), grid: { of: src.id, combination: 1, is_end: request.is_end }, request, code: request.code,
          prior: Math.max(0, before.combinations - 1), goPast, of: src.id, summary: { idea }, run: (gates) => runIdea(slot, request, gates),
        }));
        return { summary: summariseChecks(out.result, out.runId), data: { ...out.result, of: src.id, idea, ...(request.code ? { code: request.code } : {}) }, runId: out.runId };
      }
      if (from.kind === "bulk") {
        const number = a.combination;
        if (!number) throw new ToolInputError("Say which version with combination: its number in the bulk run.");
        const found = await slot(() => engine.bulkResult(src.id, number - 1, 1, "all"));
        if (!found) throw new ToolInputError("That bulk run has not finished.");
        const row = found.rows[0];
        if (!row) throw new ToolInputError(`That run has ${found.rows_total} versions.`);
        const picked = (src.grid as z.infer<(typeof TOOL_SPECS)["start_bulk_backtest"]["input"]>).ideas[row.idea];
        const { name: _name, end: _end, ...series } = picked;
        const isEnd = a.is_end ?? found.is_end;
        await enforceLock(ctx.userId, { ...series, is_end: isEnd });
        const size = found.ideas[row.idea].combinations;
        const local = number - found.ideas.slice(0, row.idea).reduce((n, i) => n + i.combinations, 0);
        const out = await takeTurn(ctx, series, async () => {
          // It was picked from the whole run, so the run's other instruments count too, next to every try on this one.
          const before = await searchSize(ctx.userId, series);
          const elsewhere = found.combinations - bulkCombinations([src], series).combinations;
          return gatedTests(ctx, {
            series, isEnd, label: `Checks: ${series.template} on ${series.symbol} ${barSize(series)}`, grid: { of: src.id, combination: number, is_end: isEnd },
            request: { ...series, id: src.id, combination: number, is_end: isEnd, go_past: goPast }, prior: Math.max(0, before.combinations + elsewhere - size), goPast, of: src.id, summary: {},
            run: async (gates) => {
              const r = await slot(() => engine.checks({ ...series, is_end: isEnd, combination: local, trial_sharpe_sd_annual: found.ideas[row.idea].trial_sharpe_sd_annual ?? NO_SPREAD, ...gates }));
              if (Object.entries(row.params).some(([k, v]) => r.params[k] !== v)) throw new ToolInputError("The version in the bulk run and the one tested do not match, so nothing was kept.");
              return { ...r, combination: number, combinations: found.combinations };
            },
          });
        });
        return { summary: summariseChecks(out.result, out.runId), data: { ...out.result, of: src.id }, runId: out.runId };
      }
      if (from.kind !== "backtest" && from.kind !== "validation")
        throw new ToolInputError("These tests cover ideas, template backtests, validations and bulk runs. For AI written code, call test_idea with the code.");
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
      // The held back sessions are the ones after is_end, which the first backtest may have stopped short of.
      const { end: _end, ...rest } = req;
      const series = { ...rest, ...(ds.held_end ? { end: ds.held_end } : {}) };
      await enforceLock(ctx.userId, { ...series, is_end: isEnd });
      const before = await searchSize(ctx.userId, series);
      try {
        const out = await takeTurn(ctx, series, () => gatedTests(ctx, {
          series, isEnd, label: `Checks: ${series.template} on ${series.symbol} ${barSize(series)}`, grid: { of: src.id, combination, is_end: isEnd },
          request: { ...series, id: src.id, combination, is_end: isEnd, go_past: goPast }, prior: Math.max(0, before.combinations - src.combinations), goPast, of: src.id, summary: {},
          run: (gates) => slot(() => engine.checks({ ...series, is_end: isEnd, combination, ...gates })),
        }));
        return { summary: summariseChecks(out.result, out.runId), data: { ...out.result, of: src.id }, runId: out.runId };
      } catch (e) {
        if (e instanceof Error && e.message.includes("is_end must leave"))
          throw new ToolInputError(`There are no sessions after ${isEnd} to hold back. Give an earlier is_end. The first backtest already showed those days, so they cannot be used for a final exam.`);
        throw e;
      }
    }
    case "time_of_day_profile": {
      let stops: string | undefined;
      if (ctx.via === "agent") {
        args = withSlots((args ?? {}) as Record<string, unknown>);
        const given = studySeries(args as Record<string, unknown>);
        const found = resolveSeries(given, isCryptoMarket(given.market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
        if ("error" in found) throw new ToolInputError(found.error);
        const saved = await db.instrument.findFirst({ where: { userId: ctx.userId, market: found.market, symbol: found.symbol }, select: { timezone: true } });
        const whole = fillStudy((args ?? {}) as Record<string, unknown>, found, await lockStart(ctx.userId, found), saved?.timezone);
        if ("error" in whole) throw new ToolInputError(whole.error);
        ({ args, stops } = whole);
      }
      const a = parse(name, args);
      await openDaysOnly(ctx, a);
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
      if (stops) summary += `\n${stops}`;
      if (oos?.looksBefore) summary += `\nCONTAMINATED OOS: this out of sample window on this series was looked at ${oos.looksBefore} times before.`;
      return { summary, data: { ...r, oos_looks_before: oos?.looksBefore ?? null }, runId };
    }
    case "study_condition": {
      const a = parse(name, args);
      const found = resolveSeries(a, isCryptoMarket(a.market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
      if ("error" in found) throw new ToolInputError(found.error);
      return takeTurn(ctx, found, () => studyCondition(ctx, slot, a, found));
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
      await openDaysOnly(ctx, a);
      const key = seriesKey(a);
      // Everything tried on this instrument counts toward the deflated Sharpe's trials.
      const priorTrials = (await searchSize(ctx.userId, a)).combinations;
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
      const head = `Earlier tries on ${instrument(a)}: ${priorTrials} (counted in the deflated Sharpe).${r.unfiltered ? `\nTemplate without the filter: IS ${JSON.stringify(r.unfiltered.in_sample)} | OOS ${JSON.stringify(r.unfiltered.out_of_sample)}` : ""}`;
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
      // Every earlier bulk combination that ran counts toward this run's deflated Sharpe (runs GitHub refused are left
      // out), and so does everything else already tried on the instruments it searches.
      const prior = await db.searchRun.aggregate({ where: { userId: ctx.userId, label: { startsWith: "Bulk: " }, NOT: { summary: { path: ["status"], equals: "failed_to_start" } } }, _sum: { combinations: true } });
      // One count per set of prices: ownTries already takes in the spot, perpetual and futures that share them.
      const instruments = [...new Map(a.ideas.map((i) => [underlying(i), i])).values()];
      const own = await Promise.all(instruments.map((i) => ownTries(ctx.userId, i)));
      const priorTrials = own.reduce((n, x) => n + x.combinations, prior._sum.combinations ?? 0);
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
        summary: `Bulk run ${row.id} started on GitHub Actions: ${combos} combinations across ${a.ideas.length} ideas, ${priorTrials} earlier tries counted: every bulk run, and all other tests on these instruments. Days after ${a.is_end} stay closed. Check it with get_bulk_backtest.`,
        data: { id: row.id, combinations: combos, prior_trials: priorTrials, status: "queued" },
        runId: row.id,
      };
    }
    case "test_option_idea": {
      const a = parse(name, optionArgs(args)) as OptionSettings;
      if (a.range_minutes % a.signal_minutes) throw new ToolInputError("The break bars must divide the opening range.", "Not run: the bars that judge the break must divide the opening range.");
      const inst = { market: "nse", symbol: a.underlying };
      const words = ctx.via === "agent" ? (ctx.words ?? "") : "";
      // One test at a time per instrument, as for test_idea, so two chats never set two splits.
      return takeTurn(ctx, inst, async () => {
      let lock = await lockStart(ctx.userId, inst);
      if (!lock) {
        const found = resolveSeries({ ...inst, timeframe: "1m" }, (await engine.lakeHoldings()).series);
        if ("error" in found) throw new ToolInputError(found.error);
        const stored = (await engine.lakeHoldings()).series.find((x) => x.market === "nse" && x.symbol === a.underlying && x.timeframe === "1m");
        if (!stored?.first || !stored.last) throw new ToolInputError(`The stored days of nse/${a.underlying} are not counted yet. Try again in a minute.`);
        const months = heldBackAsked(words);
        const first = Date.parse(stored.first.slice(0, 10)), last = Date.parse(stored.last.slice(0, 10));
        // The newest 30% of the calendar, or the months the user asked for. Every later idea on the index uses it too.
        lock = months ? monthsBefore(stored.last.slice(0, 10), months) : new Date(first + 0.7 * (last - first)).toISOString().slice(0, 10);
        await db.oosLock.create({ data: { userId: ctx.userId, series: lockSeries(found), oosStart: new Date(`${lock}T00:00:00Z`), reason: months ? "Split given with the first idea" : "Set by the first idea: the newest 30% of the days" } }).catch(() => null);
        // Only a split that is stored may be used: another write may have set an earlier one.
        lock = await lockStart(ctx.userId, inst);
        if (!lock) throw new ToolInputError("The held back days could not be set, so nothing ran. Ask again.");
      }
      const before = await searchSize(ctx.userId, inst);
      const rule = { ...a, lot: OPTION_LOT[a.underlying], held_back_from: lock, read_held_back: false };
      const label = `Option test: buy the ATM call or put on a ${a.range_minutes} minute range break of ${a.underlying}`;
      const runId = await ledger(ctx, {
        label, grid: rule, combinations: 1,
        dataset: { market: "nse", symbol: a.underlying, timeframe: "1m", options: true, held_back_from: lock },
        summary: { kind: "option_test", is_idea: true, status: "starting", tries: before.combinations + 1 },
      });
      try {
        await dispatchIdeaRun(runId, { jobs: [{ name: label, kind: "option_orb", rule }] });
      } catch (e) {
        await db.searchRun.update({ where: { id: runId }, data: { summary: { kind: "option_test", is_idea: true, status: "failed_to_start", error: String((e as Error).message) } } });
        throw new ToolInputError((e as Error).message);
      }
      await db.searchRun.update({ where: { id: runId }, data: { summary: { kind: "option_test", is_idea: true, status: "queued", tries: before.combinations + 1 } } });
      return {
        summary: `Started the option test on GitHub Actions (run ${runId}), try ${before.combinations + 1} on nse/${a.underlying}. It reads the days before ${lock}; the held back days stay closed. It takes about 10 to 30 minutes. Read it with get_option_idea. No result yet: give no numbers.`,
        data: { kind: "option_test", id: runId, status: "queued", held_back_from: lock },
        runId,
      };
      });
    }
    case "get_option_idea": {
      const a = parse(name, args);
      const run = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId, label: { startsWith: "Option test: " } } });
      if (!run) throw new ToolInputError("No option test with that id.");
      const r = await slot(() => engine.ideaRunResult(run.id));
      if (!r) {
        const st = await ideaRunState(run.id).catch(() => null);
        const state = st ? `${st.status}${st.conclusion ? ` (${st.conclusion})` : ""}` : "not found on GitHub yet";
        return { summary: `Option test ${run.id} is ${state}. No result yet.`, data: { id: run.id, finished: false, github: st } };
      }
      const job = r.jobs[0];
      if (!job || !job.ok) return { summary: `Option test ${run.id} failed: ${job && !job.ok ? job.error : "no result"}.`, data: r, runId: run.id };
      const rule = run.grid as Record<string, unknown>;
      const stored = (run.summary ?? {}) as Record<string, unknown>;
      if (stored.status !== "done") await db.searchRun.update({ where: { id: run.id }, data: { summary: storable({ ...stored, status: "done", built_on: { ...job.built_on, trades: undefined } }) as object } });
      return {
        summary: [
          `${run.label}. Run ${run.id}, try ${stored.tries ?? "?"} on nse/${String(rule.underlying)}.`,
          `Built on days, after charges and ${String(rule.slippage_points)} points of slippage a fill, one lot of ${String(rule.lot)}, capital ${String(rule.capital)}:`,
          part(job.built_on),
          `Held back days from ${String(rule.held_back_from)} were not read.`,
          "Fills are minute prices: the option's open in the minute after the signal. Charges are Dec 2026 rates on every day; older days paid less STT. A backtest is not proof of an edge.",
        ].join("\n"),
        data: r,
        runId: run.id,
      };
    }
    case "get_bulk_backtest": {
      const a = parse(name, args);
      const run = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId, OR: [{ label: { startsWith: "Bulk: " } }, { label: { startsWith: UNIVERSE_LABEL } }] } });
      if (!run) throw new ToolInputError("No bulk run with that id.");
      if (run.label.startsWith(UNIVERSE_LABEL)) {
        const view = await slot(() => readUniverse(ctx.userId, run));
        return { summary: view.head ? universeSummary(view.head, Boolean(view.rereads)) : `All stocks test ${run.id}: ${view.state}`, data: view, runId: run.id };
      }
      const r = await slot(() => engine.bulkResult(run.id, a.offset ?? 0, a.limit ?? 50, a.only ?? "all"));
      if (!r) {
        const st = await bulkRunState(run.id).catch(() => null);
        const state = st ? `${st.status}${st.conclusion ? ` (${st.conclusion})` : ""}` : "not found on GitHub yet";
        return { summary: `Bulk run ${run.id} is ${state}.${st?.url ? ` Logs: ${st.url}` : ""}`, data: { id: run.id, finished: false, github: st } };
      }
      const stored = (run.summary ?? {}) as Record<string, unknown>;
      if (stored.status !== "done") {
        const { rows: _rows, ...head } = r;
        await db.searchRun.update({ where: { id: run.id }, data: { summary: storable({ kind: "bulk", status: "done", ...head }) as object } });
      }
      const n = (v: number | null | undefined, d = 2) => (v == null ? "n/a" : v.toFixed(d));
      const seven7 = (m: BulkRow["in_sample"]) =>
        `trades ${m.total_trades}, win ${n(m.win_rate, 1)}%, PF ${m.profit_factor_infinite ? "inf" : n(m.profit_factor)}, Sharpe ${n(m.sharpe)}, return ${n(m.return_pct)}%, max DD ${n(m.max_drawdown_pct)}%, ${n(m.trades_per_day, 3)}/day`;
      const lines = r.rows.map((x) => `${x.i + 1}. idea ${x.idea + 1} ${JSON.stringify(x.params)} | IS ${seven7(x.in_sample)} | DSR ${n(x.dsr, 3)}${x.survived ? " | survived" : ""}`);
      const val = r.validation.map((v) =>
        v.skipped
          ? `Idea ${v.idea + 1} (${v.name}): ${v.survivors} survivors, further checks skipped: ${v.skipped}`
          : `Idea ${v.idea + 1} (${v.name}): ${v.survivors} survivors, probability of overfitting across all of the idea's versions ${v.pbo && "pbo" in v.pbo ? n(v.pbo.pbo, 3) : `n/a (${v.pbo?.skipped ?? "not measured"})`}` +
            (v.walk_forward ? `, walk forward efficiency ${n(v.walk_forward.efficiency?.wfe)}` : ""),
      );
      return {
        summary: [
          `Bulk run ${run.id}: ${r.combinations} combinations, ${r.n_trials} trials in the deflated Sharpe (${r.prior_trials} from earlier runs), in sample to ${r.is_end}. Gates (${r.gate_rule}): ${r.gates.map((g) => `${g.metric} ${g.op} ${g.value}`).join(", ") || "none"}. ${r.survivors} survived.`,
          `Discovery rows ${r.offset + 1} to ${r.offset + r.rows.length} of ${r.rows_total}${a.only === "survivors" ? " survivors" : ""}:`,
          ...lines,
          ...(val.length ? ["In sample checks of the survivors:", ...val] : []),
          `The days after ${r.is_end} were not read. When the user picks a version, run_checks with this run id and its number tests it in order and opens them last.`,
        ].join("\n"),
        data: r,
        runId: run.id,
      };
    }
    case "run_python_strategy": {
      const a = needCode(parse(name, args));
      await openDaysOnly(ctx, a);
      const before = await searchSize(ctx.userId, a);
      const passedCheck = await db.searchRun.findFirst({
        where: { userId: ctx.userId, dataset: { path: ["fingerprint", "code_sha256"], equals: sha256Hex(a.code) }, summary: { path: ["tests"], equals: CHECK_TESTS }, AND: { summary: { path: ["passed"], equals: true } } },
        orderBy: { createdAt: "desc" },
        select: { id: true, summary: true },
      });
      if (!passedCheck)
        throw new ToolInputError("This exact code has no passed check. Call check_strategy_code with it first, fix every error, then run the same code unchanged.");
      const declared = Object.keys((await engine.codeCheck({ code: a.code })).params ?? {});
      if (declared.length) {
        const prior = a.is_end && countsEarlier(ctx, a.count_prior_trials) ? before.combinations : 0;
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
      const { r, row, isEnd, req, x, trades, truncated } = await rebuildTrades(ctx, slot, a.id, a.combination);
      const page = { offset: a.offset ?? 0, limit: a.limit ?? 50 };
      const stats = tradeStats(trades);
      const shown = trades.slice(page.offset, page.offset + page.limit);
      const lines = shown.map((t, i) => `${page.offset + i + 1}. ${t.side} ${t.entry_ts} @ ${t.entry} -> ${t.exit_ts} @ ${t.exit} ${t.reason} pnl ${t.pnl} mae ${t.mae ?? "n/a"} mfe ${t.mfe ?? "n/a"}`);
      const more = page.offset + shown.length < trades.length ? `\nTrades ${page.offset + 1} to ${page.offset + shown.length} of ${trades.length}; next offset ${page.offset + shown.length}.` : "";
      return {
        summary: `${r.label}, combination ${a.combination} ${JSON.stringify(row.params)}${isEnd ? `, in sample only (to ${isEnd})` : ""}.\n${summariseDeep(x)}\nTrade stats: ${JSON.stringify(stats)}\n${lines.join("\n")}${more}${truncated ? `\nThe engine lists only the first ${(x.trades ?? []).length.toLocaleString("en-US")} of ${x.total_trades.toLocaleString("en-US")} trades. The metrics and risk figures use all of them; the list, its trade stats (streaks, by year), its charts and Monte Carlo cover the listed ones only.` : ""}`,
        data: { kind: "run_trades", label: r.label, combination: a.combination, params: row.params, in_sample_to: isEnd, metrics: x.metrics, exit_reasons: x.exit_reasons, deep: x.deep, stats, trades: shown, total: trades.length, offset: page.offset,
          // Every listed trade, for the charts in chat. The engine caps the list, so the full count goes with it.
          curve: trades.map(({ exit_ts, pnl }) => ({ exit_ts, pnl })), capital: req.execution.capital, all: x.total_trades, truncated },
      };
    }
    case "series_stats": {
      let stops: string | undefined;
      if (ctx.via === "agent") {
        const given = { ...STATS_DEFAULTS, timeframe: "1d", ...((args ?? {}) as { market?: string; symbol?: string; timeframe?: string }) };
        const market = String(given.market ?? "");
        const found = resolveSeries({ ...given, market, symbol: String(given.symbol ?? "") }, isCryptoMarket(market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series);
        if ("error" in found) throw new ToolInputError(found.error);
        const saved = await db.instrument.findFirst({ where: { userId: ctx.userId, market: found.market, symbol: found.symbol }, select: { timezone: true } });
        const whole = fillStudy(given, found, await lockStart(ctx.userId, found), saved?.timezone);
        if ("error" in whole) throw new ToolInputError(whole.error);
        ({ args, stops } = whole);
      }
      const a = parse(name, args);
      await enforceLock(ctx.userId, a);
      const r = await slot(() => engine.seriesStats(a));
      const label = `Series stats: ${a.symbol} ${a.timeframe} ${a.level}`;
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request: a, result: r });
      const runId = await ledger(ctx, { label, grid: { max_lag: a.max_lag, vr_lags: a.vr_lags }, combinations: 1, dataset: dataset(a, { request: a, fingerprint }), summary: { kind: "series_stats", ...r, fingerprint: undefined } });
      return { summary: [summariseSeriesStats(r), stops].filter(Boolean).join("\n"), data: { ...r, kind: "series_stats" }, runId };
    }
    case "compare_series": {
      const a = parse(name, args);
      const stored = isCryptoMarket(a.market.toLowerCase()) && isCryptoMarket(a.other_market.toLowerCase()) ? [] : (await engine.lakeHoldings()).series;
      const find = (market: string, symbol: string, held = stored) => {
        const found = resolveSeries({ market, symbol, timeframe: a.timeframe, resample_minutes: a.resample_minutes, hours: a.hours }, isCryptoMarket(market.toLowerCase()) ? [] : held);
        if ("error" in found) throw new ToolInputError(found.error);
        return found;
      };
      let one = find(a.market, a.symbol), two = find(a.other_market, a.other_symbol);
      if (one.timeframe !== two.timeframe) {
        // One may also be stored as daily bars: read both from a size they share.
        const sizes = (symbol: string) => new Set(stored.filter((s) => s.symbol.toLowerCase() === symbol.toLowerCase()).map((s) => s.timeframe));
        const [x, y] = [sizes(one.symbol), sizes(two.symbol)];
        const shared = stored.filter((s) => x.has(s.timeframe) && y.has(s.timeframe));
        if (shared.length) { one = find(a.market, a.symbol, shared); two = find(a.other_market, a.other_symbol, shared); }
      }
      if (one.timeframe !== two.timeframe || one.resample_minutes !== two.resample_minutes || one.hours !== two.hours)
        throw new ToolInputError(`${instrument(one)} and ${instrument(two)} are not stored with the same bar size and trading hours, so their bars cannot be matched at ${a.timeframe}.`);
      // Both series' held back days stay closed. With no lock yet, the engine leaves the newest 30% unread.
      const locks = [await lockStart(ctx.userId, one), await lockStart(ctx.userId, two)].filter((l): l is string => Boolean(l)).sort();
      const last = locks.length ? dayBefore(locks[0]) : null, asked = endInstant(a.end ?? "");
      const end = last && (asked === null || asked > Date.parse(`${last}T00:00:00Z`)) ? last : a.end;
      const request = { ...one, other_market: two.market, other_symbol: two.symbol, start: a.start, end, max_lag: a.max_lag, share: locks.length || a.end ? undefined : SPLIT_SHARE };
      const r = await slot(() => engine.relationship(request));
      const pair: [string, string] = [instrument(one), instrument(two)];
      const fingerprint = makeFingerprint({ engine: r.fingerprint, request, result: r });
      const runId = await ledger(ctx, {
        label: `Correlation: ${one.symbol} and ${two.symbol} ${barSize(one)}`, grid: { other: pair[1], max_lag: a.max_lag }, combinations: r.tests,
        dataset: dataset({ ...one, start: a.start, end }, { request, fingerprint }), summary: { kind: "relationship", ...r, pair, fingerprint: undefined },
      });
      return { summary: summariseRelationship(r, ...pair), data: { ...r, pair, kind: "relationship" }, runId };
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
      const crypto = isCryptoMarket(req.market) ? expectedBars(req) : null;
      if (isCryptoMarket(req.market) && crypto === null) throw new ToolInputError("Coinbase data needs a start date and a timeframe of 1m, 5m, 15m, 30m, 1h, 4h or 1d.");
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
      // Refuse bad arguments now, not minutes later. The job runs without the user's words, so they are applied here.
      let queuedArgs = a.args as object;
      if (a.tool === "test_idea") {
        const idea = parse("test_idea", await shaped(ctx.userId, a.tool, a.args));
        holdToWords(ctx.via === "agent" ? (ctx.words ?? "") : "", idea);
        queuedArgs = idea;
      } else parse(a.tool, a.args);
      const queued = await db.job.count({ where: { userId: ctx.userId, status: { in: ["queued", "running"] } } });
      if (queued >= 20) throw new ToolInputError("20 jobs are already queued or running. Wait for some to finish.");
      const job = await db.job.create({ data: { userId: ctx.userId, tool: a.tool, args: queuedArgs, via: ctx.via }, select: { id: true } });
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
      if (ctx.via !== "app" && a.oos_start > was) throw new ToolInputError(`${series} is locked from ${was}. A later date would open held back days, so only the user can do that, not the agent, the API or MCP. An earlier date is allowed.`);
      if (!a.reason) throw new ToolInputError(`${series} is locked from ${was}. Moving the lock needs a reason, and the window from ${was} will count as contaminated.`);
      const history = [...(Array.isArray(old.history) ? (old.history as unknown[]) : []), { oos_start: was, moved_at: new Date().toISOString(), reason: a.reason }];
      await db.oosLock.update({ where: { id: old.id }, data: { oosStart: start, reason: a.reason, history: history as object } });
      const still = await lockStart(ctx.userId, a);
      return {
        summary: `${still && still < a.oos_start ? `A related series is locked from ${still}, and that earlier date still applies. ` : ""}Lock on ${series} moved from ${was} to ${a.oos_start}. CONTAMINATED OOS: data from ${was < a.oos_start ? was : a.oos_start} on may have been seen under the old lock, so it can no longer prove a success. ${history.length} moves on record.`,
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
          await enforceLock(ctx.userId, { ...req, ...searchSplit(ds) });
          const x = await slot(() => engine.backtest(req));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.rows, x.rows] };
          break;
        }
        case "validation": {
          const { count_prior_trials: _c, ...req } = parse("validate_strategy", ds.request);
          await openDaysOnly(ctx, req);
          const x = await slot(() => engine.validate({ ...req, prior_trials: Number(ds.prior_trials ?? 0) }));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.rows, x.rows] };
          break;
        }
        case "time_profile": {
          const req = parse("time_of_day_profile", ds.request);
          await openDaysOnly(ctx, req);
          const x = await slot(() => engine.timeProfile(req));
          fresh = { engine: x.fingerprint, result: x, compare: [stored.buckets, x.buckets] };
          break;
        }
        case "code": {
          const req = needCode(parse("run_python_strategy", ds.request));
          await openDaysOnly(ctx, req);
          const x = await pythonRun(slot, req);
          fresh = { engine: x.bars.fingerprint, result: x.result, code: req.code, compare: [stored.score, x.score] };
          break;
        }
        case "code_grid": {
          const req = needCode(parse("run_python_strategy", ds.request));
          // A search's own end is the last open day it read; an in and out of sample grid is checked like a validation.
          await (searchSplit(ds).is_end ? enforceLock(ctx.userId, { ...req, ...searchSplit(ds) }) : openDaysOnly(ctx, req));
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
        case "events": {
          const { condition: _c, code, horizons, ...series } = ds.request as IdeaSeries & { start?: string; end?: string; condition: string; code: string; horizons: number[] };
          await openDaysOnly(ctx, series);
          const run = await runPythonCondition(code, barsToCsv(await codeBars(slot, series)));
          if (!run.ok) throw new EngineError(`The code failed: ${run.error}`);
          const x = await slot(() => engine.events({ ...series, events: run.events, horizons, to_close: true, tests: Number(stored.tests) }));
          fresh = { engine: x.fingerprint, result: x, code, compare: [stored.rows, x.rows] };
          break;
        }
        default:
          throw new ToolInputError("Reruns cover backtests, validations, time profiles, condition studies, code checks, code runs and code grids.");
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
      // A looser gate lets a stopped test run on into the held back days, so only the user loosens one.
      const looser = GATES.filter((g) => {
        const was = before[g.key], now = d[g.key];
        return now !== undefined && was != null && (now === null || (g.dir === "min" ? now < was : now > was));
      });
      if (ctx.via !== "app" && looser.length)
        throw new ToolInputError(`Not changed: that would loosen ${looser.map((g) => `"${g.label}" (now ${before[g.key]})`).join(" and ")}. Only the user loosens or turns off a gate, on the Gates page. Tightening is allowed.`);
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
        where: { userId: ctx.userId, deletedAt: null }, orderBy: { createdAt: "desc" }, take: a.limit ?? 20,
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
