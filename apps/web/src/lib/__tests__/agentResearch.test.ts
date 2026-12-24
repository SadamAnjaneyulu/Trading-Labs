import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

type Fake = Mock<(...a: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const clean = { probes: 10, changed: 0, compared: 20, entry_bar: 0, first: null };
const h = vi.hoisted(() => ({
  engine: {} as Record<string, Fake>, db: {} as Record<string, Record<string, Fake>>, check: null as unknown as Fake, dispatch: null as unknown as Fake, python: null as unknown as Fake, jobs: null as unknown as Fake, condition: null as unknown as Fake,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));
vi.mock("@/lib/codeRunner", () => ({ runPythonCheck: (...a: unknown[]) => h.check(...a), runPythonJobs: (...a: unknown[]) => h.jobs(...a), runPythonCondition: (...a: unknown[]) => h.condition(...a), runPythonGrid: vi.fn(async () => ({ ok: true, tradesCsv: "", stdout: "" })), runPythonStrategy: (...a: unknown[]) => h.python(...a) }));
vi.mock("@/lib/bulk", () => ({ dispatchBulk: (...a: unknown[]) => h.dispatch(...a), bulkRunState: vi.fn() }));
vi.mock("../research/jobs", () => ({ scheduleDrain: vi.fn() }));

import { freshHistory, stepsNote } from "../agentHistory";
import { describeCoverage, describeOptions, searchSeries } from "../research/coverage";
import { DEFAULT_GATES } from "../constants";
import { summariseFunded, summariseProfile } from "../research/format";
import { bulkCombinations } from "../research/grid";
import { TOOL_SPECS } from "../research/specs";
import { runTool } from "../research/tools";
import { runAgent, type ChatMessage, type ToolRunner } from "../ai";
import { startingGroups } from "../agentGroups";
import { allStocksCall } from "../research/setups";
import { openHeldBack, readUniverse } from "../research/universe";

const ctx = { userId: "u", via: "agent" as const };
const ex = { point_value: 65, contracts: 1, cost_per_contract: 0, slippage_points: 0, intrabar: "stop_first", capital: 1000 };
const s = { market: "nse", symbol: "NIFTY", timeframe: "1m" };
const dates = ["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08"];
const code = "PARAMS = {'n': 5}\ndef strategy(bars, ex):\n    return []\n";
const cuts = (cut: string[]) => cut.map((c) => ({ cut: c, last_ts: `${c}T00:00:00Z`, trades: [] }));

beforeEach(() => {
  for (const o of [h.engine, h.db]) for (const k of Object.keys(o)) delete (o as Record<string, unknown>)[k];
  h.db.oosLock = { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) };
  h.db.searchRun = {
    create: vi.fn(async () => ({ id: "run1" })), update: vi.fn(), findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []),
    aggregate: vi.fn(async () => ({ _sum: { combinations: 0 }, _count: { _all: 0 } })),
  };
  h.db.instrument = { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) };
  h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: { n: 5 }, code_sha256: "" }));
  h.engine.lakeBars = vi.fn(async () => ({ rows: dates.length, truncated: false, columns: { ts: dates.map((d) => `${d}T04:00:00Z`), session_date: dates, open: [], high: [], low: [], close: [], volume: [] } }));
  h.check = vi.fn(async (_c: string, _b: string, _e: unknown, cut: string[]) => ({ ok: true, full: [], cuts: cuts(cut), future: clean, stdout: "" }));
  h.dispatch = vi.fn();
});

describe("market data list for a model", () => {
  const one = (market: string, symbol: string) => ({ market, symbol, timeframe: "1m", rows: 10, first: "2020-01-01", last: "2026-12-21", sessions: 5 });
  const lake = [
    ...Array.from({ length: 1000 }, (_, i) => one("nse", `AAA${i}`)),
    ...Array.from({ length: 70 }, (_, i) => one("nse", `NIFTY_FUT_20${20 + (i % 7)}-0${1 + (i % 9)}-2${i % 9}`)),
    one("nse", "NIFTY"), one("nse", "BANKNIFTY"), one("nse", "RELIANCE"), one("bse", "SENSEX"),
  ];
  it("keeps the indices and futures inside what the model reads when there are a thousand stocks", () => {
    const t = describeCoverage(lake, new Map([["nse/AAA7/1m", "2025-01-01"]])).slice(0, 4000);
    for (const x of ["nse/NIFTY 1m", "nse/BANKNIFTY 1m", "bse/SENSEX 1m", "nse/NIFTY_FUT_* 1m: 70 contracts", "nse/AAA7 1m from 2025-01-01"]) expect(t).toContain(x);
  });
  it("finds one stock by name, with an exact symbol first", () => {
    expect(describeCoverage(lake, new Map(), "reliance")).toBe("nse/RELIANCE 1m: 10 bars, 2020-01-01 to 2026-12-21, 5 sessions");
    expect(searchSeries(lake, "NIFTY")[0].symbol).toBe("NIFTY");
    expect(searchSeries(lake, "nifty fut")).toHaveLength(70);
    expect(describeCoverage(lake, new Map(), "zzz")).toContain("No stored series matches");
    expect(describeCoverage([], new Map())).toContain("empty");
  });
  it("lists a series the engine has not counted yet, and says options cannot be tested", async () => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ ...s, rows: null, first: null, last: null, sessions: null, bytes: 1, from_year: 2020, to_year: 2026 }],
      options: [{ market: "nse", underlying: "NIFTY", expiry: "2024-01-25", bytes: 1 }, { market: "nse", underlying: "NIFTY", expiry: "2021-01-28", bytes: 1 }], uncounted: 1, as_of: "" }));
    const r = await runTool(ctx, "list_market_data", {});
    expect(r.summary).toContain("nse/NIFTY 1m: 2020 to 2026, bars not counted yet");
    expect(r.summary).toContain("nse/NIFTY 2 expiries, 2021-01-28 to 2024-01-25");
    expect(r.summary).toContain("no research tool can backtest them yet");
    expect(describeOptions([])).toBe("");
  });
  it("offers published costs as suggestions when nothing is saved", async () => {
    const r = await runTool(ctx, "list_instruments", {});
    expect(r.summary).toContain("NIFTYFUT: point value 65");
    expect(r.summary).toContain("list it as an assumption");
    const outside = await runTool({ userId: "u", via: "mcp" }, "list_instruments", {});
    expect(outside.summary).toContain("only after the user confirms");
  });
});

describe("a long time profile", () => {
  it("shows the model the strongest slots, not the first ones of the day", () => {
    const buckets = Array.from({ length: 288 }, (_, i) => ({
      bucket: `slot${i}`, flagged: i === 250, in_sample: { n: 365, mean_bps: 1, t_stat: i === 250 ? -5 : i / 1000, p_value: 0.5, q_value: 0.5, hit_rate: 50 }, out_of_sample: null,
    }));
    const r = { group: "time_of_day", bucket_minutes: 5, tz: "UTC", return_kind: "bar", sessions: 365, first_session: "a", last_session: "b", tests: 288, is_end: null, fdr_alpha: 0.05, buckets } as never;
    const t = summariseProfile(r, undefined, "r1", 15);
    expect(t).toContain("slot250* | 365");
    expect(t).toContain("picked after seeing the results");
    expect(t.length).toBeLessThan(4000);
    expect(summariseProfile(r, { offset: 0, limit: 120 })).toContain("slot0 |");
  });
});

describe("out of sample lock", () => {
  beforeEach(() => { h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2025-01-01T00:00:00Z") })); });
  const idea = { ...s, template: "gap", params: { gap_pct: [1, 2] }, execution: ex };

  it("stops a bulk run whose in sample reaches into the locked window, and starts one that does not", async () => {
    const bulk = { ideas: [idea], gates: [], gate_rule: "all", max_minutes: 10 };
    await expect(runTool(ctx, "start_bulk_backtest", { ...bulk, is_end: "2025-06-30" })).rejects.toThrow(/locked from 2025-01-01/);
    expect(h.dispatch).not.toHaveBeenCalled();
    await runTool(ctx, "start_bulk_backtest", { ...bulk, is_end: "2024-12-31" });
    expect(h.dispatch).toHaveBeenCalledOnce();
  });

  it("stops a code check that would read locked bars", async () => {
    await expect(runTool(ctx, "check_strategy_code", { ...s, code, execution: ex })).rejects.toThrow(/locked/);
    expect(h.engine.lakeBars).not.toHaveBeenCalled();
    expect((await runTool(ctx, "check_strategy_code", { ...s, end: "2024-12-31", code, execution: ex })).summary).toContain("Check PASSED");
  });
});

/** A grid from the agent needs days already held back, and stored bars to build from. */
function heldBackFrom(day: string) {
  h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date(`${day}T00:00:00Z`) }));
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "nse", symbol: "NIFTY", timeframe: "1m" }], options: [] }));
}

describe("search size", () => {
  const run = (status: string, ...ideas: [string, number[]][]) => ({ summary: { status }, grid: { ideas: ideas.map(([symbol, a]) => ({ ...s, symbol, params: { a, b: [1, 2] } })) } });
  it("counts a bulk run's combinations on this series only, and not a run that never started", () => {
    const runs = [run("done", ["NIFTY", [1, 2, 3]], ["SENSEX", [1]]), run("failed_to_start", ["NIFTY", [1]]), run("queued", ["SENSEX", [1]])];
    expect(bulkCombinations(runs, s)).toEqual({ combinations: 6, runs: 1 });
  });
  it("shows them on the next backtest", async () => {
    heldBackFrom("2026-01-01");
    h.db.searchRun.findMany = vi.fn(async () => [run("done", ["NIFTY", [1, 2, 3]])]);
    h.engine.backtest = vi.fn(async () => ({ template: "gap", combinations: 1, bars: 1, sessions: 1, first_session: "a", last_session: "b", execution: ex, rows: [] }));
    const r = await runTool(ctx, "run_backtest", { ...s, hours: "09:15-15:30 Asia/Kolkata", template: "gap", params: { gap_pct: 1 }, execution: ex });
    expect(r.summary).toContain("Search size on nse/NIFTY, every bar size: 7 combinations over 2 runs");
    expect(h.engine.backtest.mock.calls[0][0]).toMatchObject({ hours: "09:15-15:30 Asia/Kolkata" });
  });
});

describe("code checks", () => {
  it("tests both ends of the grid, and fails when only one of them looks ahead", async () => {
    const ask = { ...s, code, execution: ex, params: { n: [10, 20, 30] } };
    expect((await runTool(ctx, "check_strategy_code", ask)).summary).toContain("Check PASSED");
    expect(h.check.mock.calls.map((c) => c[4])).toEqual([{ n: 5 }, { n: 10 }, { n: 30 }]);
    h.check = vi.fn(async (_c: string, _b: string, _e: unknown, cut: string[], params: { n: number }) => ({ ok: true, full: params.n === 30 ? [["2024-01-01T05:00:00Z", 9]] : [], cuts: cuts(cut), future: clean, stdout: "" }));
    const bad = await runTool(ctx, "check_strategy_code", ask);
    expect(bad.summary).toContain("Check FAILED");
    expect(bad.summary).toContain('with {"n":30}');
  });

  it("runs the code of an earlier check by its id, for this user only", async () => {
    h.db.searchRun.findFirst = vi.fn(async (q: { where: { id?: string } }) => (q.where.id === "chk" ? { grid: { code } } : null));
    await expect(runTool(ctx, "run_python_strategy", { ...s, check_id: "chk", execution: ex, n_trials: 1, params: { n: 5 } })).rejects.toThrow(/no passed check/);
    expect(h.db.searchRun.findFirst.mock.calls[0][0].where).toMatchObject({ id: "chk", userId: "u" });
    await expect(runTool(ctx, "run_python_strategy", { ...s, check_id: "other", execution: ex, n_trials: 1 })).rejects.toThrow(/No code check with id other/);
    await expect(runTool(ctx, "run_python_strategy", { ...s, check_id: "chk", code, execution: ex, n_trials: 1 })).rejects.toThrow(/only one/);
  });
});

describe("exchange hours and follow ups", () => {
  it("takes a clock window with a time zone and nothing else", () => {
    const ok = (hours: string) => TOOL_SPECS.series_stats.input.safeParse({ ...s, hours, level: "bars", max_lag: 20, vr_lags: [2] }).success;
    expect(ok("09:15-15:30 Asia/Kolkata")).toBe(true);
    for (const bad of ["09:15-15:30", "9:15-15:30 Asia/Kolkata", "all day"]) expect(ok(bad)).toBe(false);
  });
  it("hands the next question the runs behind the last answer, without the code", () => {
    const t = stepsNote([{ tool: "run_backtest", args: { symbol: "NIFTY", code: "secret" }, ok: true, runId: "r9", result: {} }, { tool: "series_stats", args: {}, ok: false, error: "no bars" }]);
    expect(t).toContain('run_backtest {"symbol":"NIFTY"} (run id r9)');
    expect(t).toContain("series_stats {} failed: no bars");
    expect(t).not.toContain("secret");
    expect(stepsNote()).toBe("");
  });
  it("forgets the earlier test once a new idea has been tested, and keeps what led to the newest one", () => {
    const row = (content: string, tested = false) => ({ content, tested });
    const first = [row("idea A"), row("A made 40%", true), row("why?"), row("because"), row("idea B"), row("which bars?"), row("5m")];
    expect(freshHistory(first)).toHaveLength(7);
    const kept = freshHistory([...first, row("B failed", true), row("now with a 2% stop")]).map((r) => r.content);
    expect(kept).toEqual(["why?", "because", "idea B", "which bars?", "5m", "B failed", "now with a 2% stop"]);
    expect(kept.join()).not.toContain("40%");
  });
});

describe("strategy registry tools", () => {
  it("creates with a name and market, changes only the given fields, and only the user's rows", async () => {
    h.db.strategy = { count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: "s1" })), updateMany: vi.fn(async () => ({ count: 1 })) };
    await expect(runTool(ctx, "save_strategy", { name: "BTC bias" })).rejects.toThrow(/name and a market/);
    await runTool(ctx, "save_strategy", { name: "BTC bias", market: "Crypto", rules: "study first" });
    expect(h.db.strategy.create.mock.calls[0][0].data).toEqual({ name: "BTC bias", market: "Crypto", rules: "study first", userId: "u" });
    await runTool(ctx, "save_strategy", { id: "s1", notes: "n", backtest: { sharpe: 9 } });
    expect(h.db.strategy.updateMany).toHaveBeenCalledWith({ where: { id: "s1", userId: "u" }, data: { notes: "n" } });
    h.db.strategy.updateMany = vi.fn(async () => ({ count: 0 }));
    await expect(runTool(ctx, "save_strategy", { id: "other", notes: "n" })).rejects.toThrow(/No strategy with that id/);
  });
});

describe("site control tools", () => {
  it("changes only the gates given", async () => {
    h.db.settings = { findUnique: vi.fn(async () => ({ gates: { dsr: 0.95, pbo: 0.2 } })), upsert: vi.fn() };
    await runTool(ctx, "set_gates", { pbo: 0.1 });
    expect(h.db.settings.upsert.mock.calls[0][0].update.gates).toEqual({ dsr: 0.95, pbo: 0.1 });
  });
  it("starts from the default gates when the user has saved none, like the Gates page", async () => {
    h.db.settings = { findUnique: vi.fn(async () => null), upsert: vi.fn() };
    h.db.strategy = { findMany: vi.fn(async () => []) };
    expect((await runTool(ctx, "get_gates", {})).data).toMatchObject({ thresholds: DEFAULT_GATES });
    await runTool(ctx, "set_gates", { pbo: 0.1 });
    expect(h.db.settings.upsert.mock.calls[0][0].create.gates).toEqual({ ...DEFAULT_GATES, pbo: 0.1 });
  });
  it("lists thirty paper books in pages the model can read, with each version", async () => {
    const row = { strategyId: "cm0000000000000000000000s", provider: "ICICI Direct", symbol: "NSE:NIFTY-FUT-JAN", version: 7, createdAt: new Date(), events: [],
      settings: { currency: "INR", point: 50, tick: 0.05, max: 10, fee: 40, slip: 2, loss: 25000 },
      state: { qty: -10, entry: 24512.35, realized: -12345.67, marked: -2345.6, carry: 0, dayNet: 0, day: "", halted: false, pending: { side: "close", units: 10, after: 1 }, quote: null } };
    h.db.paperBook = { findMany: vi.fn(async () => Array.from({ length: 30 }, (_, i) => ({ ...row, id: `cm00000000000000000000b${i}` }))) };
    const first = (await runTool(ctx, "list_paper_books", {})).summary;
    expect(first.length).toBeLessThan(3_800);
    expect(first).toContain("v7");
    expect(first).toContain("offset 15");
    expect((await runTool(ctx, "list_paper_books", { offset: 15 })).summary).toContain("cm00000000000000000000b29");
  });
  it("will not act on a paper book that changed after the agent read it", async () => {
    h.db.paperBook = { findFirst: vi.fn(async () => ({ id: "b", version: 8, provider: "Manual", symbol: "MNQ", state: {}, settings: {} })) };
    await expect(runTool(ctx, "paper_order", { id: "b", command: { kind: "cancel" } })).rejects.toThrow(/Invalid paper_order/);
    await expect(runTool(ctx, "paper_order", { id: "b", version: 7, command: { kind: "cancel" } })).rejects.toThrow(/Book changed/);
  });
  it("keeps every prop sim result inside the model's summary limit", () => {
    const run = { n_sims: 20000, pass_rate: 0.123456, pass_ci_low: 0.119, pass_ci_high: 0.128, fail_drawdown: 0.5, fail_daily_limit: 0.2, timed_out: 0.176544, median_days_to_pass: 14, evals_per_funded: 8.1, cost_per_funded: 1234.56, days_to_funded: 99.9, avg_days_per_attempt: 12.3, median_days_to_funded: 80, pool_days: 250, pool_trading_days: 200, capped_at_hard_limit: false };
    const runs = Array.from({ length: 11 }, (_, i) => ({ ...run, name: `${"A long strategy name ".repeat(5)}${i}` }));
    const t = summariseFunded(runs);
    expect(t.length).toBeLessThan(3_500);
    expect(t.split("\n")).toHaveLength(12);
    expect(t).toContain("12.35");
  });
  it("never simulates a prop evaluation with rules that are not saved", async () => {
    h.db.ruleSet = { findUnique: vi.fn(async () => null) };
    await expect(runTool(ctx, "run_funded_lab", { rule_set: "Apex 50k", lists: [{ strategy_id: "s1", contracts: 1 }] })).rejects.toThrow(/No saved rule set/);
  });
  it("refuses a paper book on someone else's strategy, and a quote is not a command", async () => {
    h.db.strategy = { findFirst: vi.fn(async () => null) };
    const settings = { currency: "USD", point: 2, tick: 0.25, max: 1, fee: 1, slip: 1, loss: 100 };
    await expect(runTool(ctx, "create_paper_book", { strategyId: "x", provider: "Manual", symbol: "MNQ", settings })).rejects.toThrow(/No strategy/);
    await expect(runTool(ctx, "paper_order", { id: "b", command: { kind: "tick", quote: { at: "2026-12-22T00:00:00Z", bid: 1, ask: 1 } } })).rejects.toThrow(/Invalid paper_order/);
  });
});

describe("lot size check", () => {
  it("refuses a wrong lot size before the test runs", async () => {
    heldBackFrom("2026-01-01");
    h.engine.backtest = vi.fn();
    await expect(runTool(ctx, "run_backtest", { ...s, template: "ma_cross", params: {}, execution: { ...ex, point_value: 50 } })).rejects.toThrow(/NIFTY point value is 65/);
    expect(h.engine.backtest).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
  });
  it("refuses to rerun a stored request with a wrong lot size", async () => {
    h.engine.backtest = vi.fn();
    const request = { ...s, template: "ma_cross", params: {}, execution: { ...ex, point_value: 50 } };
    h.db.searchRun.findFirst = vi.fn(async () => ({ id: "old", label: "Backtest", summary: { kind: "backtest", rows: [] }, dataset: { request, fingerprint: {} } }));
    await expect(runTool(ctx, "rerun_research_run", { id: "old" })).rejects.toThrow(/NIFTY point value is 65/);
    expect(h.engine.backtest).not.toHaveBeenCalled();
  });
});

describe("scoring AI written code", () => {
  it("tells the engine which days were tested, so Sharpe covers the whole period", async () => {
    h.python = vi.fn(async () => ({ ok: true, trades: 1, tradesCsv: "2024-01-02T04:00:00Z,10", stdout: "" }));
    h.engine.lakeBars = vi.fn(async () => ({ rows: 3, truncated: false, columns: { ts: dates.slice(0, 3).map((d) => `${d}T04:00:00Z`), session_date: [dates[0], dates[0], dates[1]], open: [], high: [], low: [], close: [], volume: [] } }));
    h.engine.score = vi.fn(async () => { throw new Error("stop here"); });
    h.db.searchRun.findFirst = vi.fn(async () => ({ id: "check1", summary: { passed: true } }));
    const plain = "def strategy(bars, ex):\n    return []\n";
    h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: null, code_sha256: "" }));
    await expect(runTool(ctx, "run_python_strategy", { ...s, code: plain, execution: ex, n_trials: 1 })).rejects.toThrow("stop here");
    expect(h.engine.score).toHaveBeenCalledWith(expect.objectContaining({ sessions: [dates[0], dates[1]] }));
  });
});

describe("the gated tests", () => {
  const request = { ...s, template: "gap", params: { gap_pct: 1 }, execution: ex, end: "2024-06-30" };
  const stored = { id: "src", combinations: 1, summary: { kind: "backtest", rows: [{}] }, dataset: { request, to: "2024-06-28" } };
  const result = (opened: boolean) => ({
    combination: 1, combinations: 1, params: {}, in_sample: { first: "2024-01-01", last: "2024-06-28", sessions: 120 }, held_back: { first: "2024-07-01", last: "2024-09-30", sessions: 60 },
    execution: ex, report: { metrics: { total_trades: 5, win_rate: 60, profit_factor: 2, sharpe: 1, return_pct: 3, max_drawdown_pct: 1, trades_per_day: 0.1, net_pnl: 30 }, dsr: 0.5, n_trials: 1, prior_trials: 0, pbo: null, pbo_note: "n/a", regimes: null },
    stress_multiple: 2, opened_held_back: opened,
    steps: ["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"].map((key) => ({ key, status: opened ? "pass" : key === "backtest" ? "fail" : "not_run", checks: [], note: null })),
  });
  beforeEach(() => {
    h.db.searchRun.findFirst = vi.fn(async () => stored);
    h.db.settings = { findUnique: vi.fn(async () => null) };
    h.db.oosLook = { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) };
  });

  it("reads past the first backtest's end, with the user's limits and the chosen pass mark", async () => {
    h.engine.checks = vi.fn(async () => result(false));
    const r = await runTool(ctx, "run_checks", { id: "src" });
    const sent = h.engine.checks.mock.calls[0][0];
    expect(sent).toMatchObject({ is_end: "2024-06-28", combination: 1, limits: DEFAULT_GATES, rule: [{ metric: "return_pct", op: ">", value: 0 }, { metric: "profit_factor", op: ">", value: 1 }] });
    expect(sent.end).toBeUndefined();
    expect(r.summary).toContain("Stopped at step 1, Backtest");
    expect(h.db.oosLook.create).not.toHaveBeenCalled();
  });

  it("records the look when the held back days are opened, and marks them seen if they were before", async () => {
    h.engine.checks = vi.fn(async () => result(true));
    expect((await runTool(ctx, "run_checks", { id: "src" })).summary).toContain("Passed all six steps");
    expect(h.db.oosLook.create).toHaveBeenCalledOnce();
    h.db.oosLook.count = vi.fn(async () => 1);
    h.engine.checks = vi.fn(async () => result(true));
    expect((await runTool(ctx, "run_checks", { id: "src" })).summary).toContain("seen before");
  });

  it("counts a held back window seen on any bar size of the instrument", async () => {
    h.db.searchRun.findFirst = vi.fn(async () => ({ ...stored, dataset: { ...stored.dataset, request: { ...request, resample_minutes: 15 } } }));
    h.engine.checks = vi.fn(async () => result(true));
    await runTool(ctx, "run_checks", { id: "src" });
    expect(h.db.oosLook.count.mock.calls[0][0].where.OR).toContainEqual({ series: { startsWith: "nse/NIFTY/" } });
    expect(h.db.oosLook.create.mock.calls[0][0].data.series).toBe("nse/NIFTY/1m@15m");
  });

  it("carries on past a failed step when asked, but leaves the held back days to the user", async () => {
    h.engine.checks = vi.fn(async () => result(false));
    await runTool(ctx, "run_checks", { id: "src", go_past: ["backtest"] });
    expect(h.engine.checks.mock.calls[0][0].go_past).toEqual(["backtest"]);
    await expect(runTool(ctx, "run_checks", { id: "src", go_past: ["held_back"] })).rejects.toThrow(/Only the user/);
    await runTool({ ...ctx, via: "app" }, "run_checks", { id: "src", go_past: ["backtest", "held_back"] });
    expect(h.engine.checks.mock.calls[1][0].go_past).toEqual(["backtest", "held_back"]);
  });

  it("will not pick a version for the user, or test a locked window", async () => {
    h.db.searchRun.findFirst = vi.fn(async () => ({ ...stored, combinations: 2, summary: { kind: "backtest", rows: [{}, {}] } }));
    await expect(runTool(ctx, "run_checks", { id: "src" })).rejects.toThrow(/Say which one/);
    h.db.searchRun.findFirst = vi.fn(async () => stored);
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2024-03-01T00:00:00Z") }));
    await expect(runTool(ctx, "run_checks", { id: "src" })).rejects.toThrow(/locked from 2024-03-01/);
  });
});

describe("edge research by time of day", () => {
  const profile = { buckets: [], sessions: 700, tests: 75, first_session: "2023-12-22", last_session: "2026-12-21", group: "time_of_day", bucket_minutes: 5, tz: "Asia/Kolkata", return_kind: "bar", fdr_alpha: 0.05, is_end: null };
  const ask = { market: "NSE", symbol: "nifty", group: "time_of_day", bucket_minutes: 5, start: "2023-12-22" };
  beforeEach(() => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ ...s, rows: 1, first: "", last: "", sessions: 1 }], options: [] }));
    h.engine.timeProfile = vi.fn(async () => profile);
  });

  it("needs no entry, exit, time zone or hours for NIFTY every 5 minutes over three years", async () => {
    await runTool(ctx, "time_of_day_profile", ask);
    expect(h.engine.timeProfile.mock.calls[0][0]).toEqual({
      market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 5, hours: "09:15-15:30 Asia/Kolkata", tz: "Asia/Kolkata",
      group: "time_of_day", bucket_minutes: 5, return_kind: "bar", fdr_alpha: 0.05, start: "2023-12-22",
    });
  });

  it("takes slots as long as the bars when no slot was named", async () => {
    await runTool(ctx, "time_of_day_profile", { market: "nse", symbol: "NIFTY", timeframe: "15m", group: "time_of_day" });
    expect(h.engine.timeProfile.mock.calls[0][0]).toMatchObject({ bucket_minutes: 15, resample_minutes: 15 });
  });

  it("answers the daily range from the instrument alone and leaves the held back days closed", async () => {
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2025-06-02T00:00:00Z") }));
    h.engine.seriesStats = vi.fn(async () => ({ level: "sessions", points: 700, max_lag: 20, hurst: 0.5, variance_ratios: [], half_life: { slope: null, t_stat: null, half_life: null, unit: "sessions" },
      days: { sessions: 700, range_pct_mean: 1.11, range_pct_median: 0.9, range_pct_90: 2, move_pct_median_abs: 1, move_pct_90_abs: 2, up_day_share: 0.5, open_to_close_up_share: 0.5, gap_pct_median_abs: 0.1, gap_fill_share: 0.5 } }));
    const r = await runTool(ctx, "series_stats", { market: "nse", symbol: "nifty" });
    expect(h.engine.seriesStats.mock.calls[0][0]).toEqual({ market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 1440, hours: "09:15-15:30 Asia/Kolkata", end: "2025-06-01", level: "sessions", max_lag: 20, vr_lags: [2, 4, 8, 16] });
    expect(r.summary).toContain("average range 1.11%");
    expect(r.summary).toContain("held back");
  });

  it("stops before the held back days and says so", async () => {
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2025-06-02T00:00:00Z") }));
    const r = await runTool(ctx, "time_of_day_profile", ask);
    expect(h.engine.timeProfile.mock.calls[0][0].end).toBe("2025-06-01");
    expect(r.summary).toContain("stops before 2025-06-01: the days from 2025-06-02 are held back");
    await expect(runTool(ctx, "time_of_day_profile", { ...ask, start: "2025-08-01" })).rejects.toThrow(/Every day asked for is held back/);
  });

  it("keeps the stored bars when the slots do not line up with the open", async () => {
    await runTool(ctx, "time_of_day_profile", { ...ask, bucket_minutes: 30 });
    expect(h.engine.timeProfile.mock.calls[0][0]).toMatchObject({ timeframe: "1m", bucket_minutes: 30 });
    expect(h.engine.timeProfile.mock.calls[0][0].resample_minutes).toBeUndefined();
    await runTool(ctx, "time_of_day_profile", { ...ask, market: "binance", symbol: "btcusdt", timeframe: "1m", bucket_minutes: 60 });
    expect(h.engine.timeProfile.mock.calls[1][0]).toMatchObject({ symbol: "BTCUSDT", timeframe: "1h", tz: "UTC" });
  });
});

describe("test_idea", () => {
  const w = {
    available: { first: "2020-01-01", last: "2026-12-21", sessions: 1700, bars: 42000 }, start: "2020-01-01T03:45:00+00:00", end: null, is_end: "2024-11-29", hold_from: "2024-12-02",
    in_sample_end: "2024-12-02T03:45:00+00:00", in_sample: { first: "2020-01-01", last: "2024-11-29", sessions: 1190 }, held_back: { first: "2024-12-02", last: "2026-12-21", sessions: 510 },
    bars: 42000, first_price: 12000, lowest_price: 7600,
  };
  const keys = ["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"];
  const result = (extra = {}) => ({
    combination: 1, combinations: 1, params: {}, in_sample: w.in_sample, held_back: w.held_back, execution: { capital: 1 },
    report: { metrics: { total_trades: 5, win_rate: 60, profit_factor: 2, sharpe: 1, return_pct: 3, max_drawdown_pct: 1, trades_per_day: 0.1, net_pnl: 30 }, dsr: 0.5, n_trials: 1, prior_trials: 0, pbo: null, pbo_note: "n/a", regimes: null },
    stress_multiple: 2, opened_held_back: false, curve: [], steps: keys.map((key) => ({ key, status: key === "backtest" ? "fail" : "not_run", checks: [], note: null })), ...extra,
  });
  const said = { entry: "fast average crosses above the slow one", exit: "the opposite cross" };
  const idea = { ...said, market: "nse", symbol: "NIFTY", timeframe: "15m", template: "ma_cross", params: { fast: 5, slow: 20, direction: "both", stop_type: "none", stop_value: 0, target_type: "none", target_value: 0, intraday: true } };
  const rule = { ...said, market: "nse", symbol: "NIFTY", timeframe: "15m", code };

  beforeEach(() => {
    h.db.settings = { findUnique: vi.fn(async () => null) };
    h.db.oosLook = { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) };
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ ...s, rows: 1, first: "", last: "", sessions: 1 }], options: [] }));
    h.engine.window = vi.fn(async () => w);
    h.engine.checks = vi.fn(async () => result());
  });

  it("needs only the instrument, the bar size and the rule, and says what it filled in", async () => {
    const r = await runTool(ctx, "test_idea", idea);
    expect(h.engine.window.mock.calls[0][0]).toMatchObject({ timeframe: "1m", resample_minutes: 15, hours: "09:15-15:30 Asia/Kolkata", share: 0.7 });
    expect(h.engine.checks.mock.calls[0][0]).toMatchObject({
      start: w.start, is_end: w.is_end, prior_trials: 0, combination: 1,
      execution: { point_value: 65, contracts: 1, cost_per_contract: 990, slippage_points: 0.1, intrabar: "stop_first", capital: 780000, fee_pct: 0, days_per_year: 252 },
    });
    expect(r.summary).toContain("Try 1 on nse/NIFTY");
    expect(r.summary).toContain("capital 780000 (default)");
    expect(r.summary).toContain("Held back 2024-12-02 to 2026-12-21");
    expect(r.summary.length).toBeLessThan(4000);
  });

  const first = "I want you to test this on Nifty and Sensex and Banknifty Build there own 2SD and when we touch them take the opposite of touch I mean reverting it to back and sl is 50 points from the band and tp is mid of the band";
  async function replay(said: string[]) {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: ["NIFTY", "BANKNIFTY", "SENSEX"].map((symbol) => ({ ...s, market: symbol === "SENSEX" ? "bse" : "nse", symbol, rows: 1, first: "", last: "", sessions: 1 })), options: [] }));
    const history: ChatMessage[] = [], words: string[] = [], replies = [];
    const fetcher = vi.fn();
    for (const content of said) {
      history.push({ role: "user", content });
      words.push(content);
      const tools: ToolRunner = async (name, args) => {
        const r = await runTool({ ...ctx, words: words.join("\n") }, name, args);
        return { forModel: r.summary, forUser: r.data, runId: r.runId };
      };
      const reply = await runAgent(history, { GROQ_API_KEY: "k" }, tools, fetcher as unknown as typeof fetch);
      history.push({ role: "assistant", content: reply.ok ? reply.text + stepsNote(reply.steps) : reply.error });
      replies.push(reply);
    }
    return { replies, fetcher };
  }

  it("replays the user's band fade chat: one question for the bar size, then all three indices, with no model", async () => {
    const { replies, fetcher } = await replay([first, "A"]);
    expect(replies[0]).toMatchObject({ ok: true, steps: [] });
    expect(replies[0].ok && replies[0].text).toContain("A) 5 minute (recommended)");
    expect(fetcher).not.toHaveBeenCalled();
    const second = replies[1];
    expect(second.steps.map((x) => [x.ok, (x.args as { symbol: string }).symbol, x.error])).toEqual([[true, "NIFTY", undefined], [true, "BANKNIFTY", undefined], [true, "SENSEX", undefined]]);
    expect(second.ok && second.text).toContain("Stopped at step 1, Backtest");
    expect(second.ok && second.text).toContain("5 minute bars");
    for (const [sent] of h.engine.checks.mock.calls)
      expect(sent).toMatchObject({ template: "band_fade", resample_minutes: 5, params: { length: 20, mult: 2, direction: "both", stop_type: "points", stop_value: 50, target_type: "mid", intraday: true } });
  });

  it("runs on their later wording too, and does not run the same idea again on a yes", async () => {
    const { replies, fetcher } = await replay([first, "Yes go ahead", "I want to test all there instuments Nifty,Banknifty and Sensex.It was a Stratergy test"]);
    expect(replies[1].steps).toHaveLength(3);
    expect(fetcher).toHaveBeenCalled();
    expect(h.engine.checks).toHaveBeenCalledTimes(3);
  });

  it("drops dates and a lot size a model made up", async () => {
    const made = { ...idea, start: "2024-12-31", end: "2025-12-31", execution: { point_value: 1, contracts: 1 } };
    await runTool({ ...ctx, words: "moving average cross on nifty 15m" }, "test_idea", made);
    expect(h.engine.window.mock.calls[0][0]).toMatchObject({ start: undefined, end: undefined });
    expect(h.engine.checks.mock.calls[0][0].execution.point_value).toBe(65);
  });

  const gap = { market: "nse", symbol: "NIFTY", timeframe: "15m", condition: "the day opens more than 1% up", code: "def condition(bars):\n    return bars['open'] > 0\n" };
  const slot = (horizon: number | string) => ({ horizon, events: 40, sessions: 40, mean_pct: 0.1, median_pct: 0.1, up_pct: 60, normal_pct: 0.01, excess_pct: 0.09, t: 3, p: 0.001, p_adjusted: 0.01, first_half_pct: 0.1, second_half_pct: 0.08, lead: horizon === 1, years: [] });

  it("measures a condition on in sample days only, counts every horizon and fixes the split", async () => {
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 7 }, _count: { _all: 2 } }));
    h.condition = vi.fn(async () => ({ ok: true, events: ["2024-01-02T04:00:00+00:00"], probes: 20 }));
    h.engine.events = vi.fn(async (b: { tests: number }) => ({ bars: 100, sessions: 40, first_session: "2020-01-01", last_session: "2024-11-29", intraday: true, events_flagged: 1, tests: b.tests, rows: [slot(1), slot("close")] }));
    const r = await runTool(ctx, "study_condition", { ...gap, horizons: [1] });
    expect(h.engine.lakeBars.mock.calls[0][0]).toMatchObject({ end: w.in_sample_end });
    expect(h.engine.events.mock.calls[0][0]).toMatchObject({ end: w.in_sample_end, horizons: [1], tests: 9 });
    expect(h.db.oosLock.create.mock.calls[0][0].data.oosStart).toEqual(new Date(`${w.hold_from}T00:00:00Z`));
    expect(h.db.searchRun.create.mock.calls[0][0].data).toMatchObject({ combinations: 2, summary: { kind: "events" }, dataset: { market: "nse", symbol: "NIFTY", is_end: w.is_end } });
    expect(h.db.oosLook.create).not.toHaveBeenCalled();
    expect(r.summary).toContain("A lead, not yet a strategy: the move 1 bar on is higher than usual.");
    expect(r.summary).toContain("were not read");

    const saved = h.db.searchRun.create.mock.calls[0][0].data;
    h.db.searchRun.findFirst = vi.fn(async () => ({ id: "run1", label: saved.label, dataset: saved.dataset, summary: saved.summary }));
    const again = await runTool(ctx, "rerun_research_run", { id: "run1" });
    expect(h.engine.events.mock.calls[1][0]).toEqual(h.engine.events.mock.calls[0][0]);
    expect(again.data).toMatchObject({ same: { code: true, result: true } });
  });

  it("counts nothing when the condition looks ahead or never holds", async () => {
    h.engine.events = vi.fn();
    h.condition = vi.fn(async () => ({ ok: false, error: "the condition looks ahead", trace: "" }));
    await expect(runTool(ctx, "study_condition", gap)).rejects.toThrow(/looks ahead/);
    h.condition = vi.fn(async () => ({ ok: true, events: [], probes: 10 }));
    await expect(runTool(ctx, "study_condition", gap)).rejects.toThrow(/never held/);
    expect(h.engine.events).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
    expect(h.db.oosLock.create).not.toHaveBeenCalled();
  });

  it("counts earlier tries against a validation even when the model says not to", async () => {
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 40 }, _count: { _all: 6 } }));
    h.engine.validate = vi.fn(async () => { throw new Error("stop here"); });
    const args = { ...s, template: "gap", params: { gap_pct: [1] }, execution: ex, end: "2024-12-31", is_end: "2024-06-28", count_prior_trials: false };
    await expect(runTool(ctx, "validate_strategy", args)).rejects.toThrow("stop here");
    await expect(runTool({ ...ctx, via: "app" }, "validate_strategy", args)).rejects.toThrow("stop here");
    expect(h.engine.validate.mock.calls.map((c) => c[0].prior_trials)).toEqual([40, 0]);
  });

  it("fails a code check when a trade's side was picked with later prices", async () => {
    h.check = vi.fn(async (_c: string, _b: string, _e: unknown, cut: string[]) => ({ ok: true, full: [["2024-01-01T05:00:00Z", 9]], cuts: cuts(cut), future: { ...clean, two_way: 4 }, stdout: "" }));
    const r = await runTool(ctx, "check_strategy_code", { ...s, end: "2024-12-31", code: "def strategy(bars, ex):\n    return []\n", execution: ex });
    expect(r.summary).toContain("Check FAILED");
    expect(r.summary).toContain("Their side was picked with prices not known at the fill.");
  });

  it("lists an idea's trades again, in sample only", async () => {
    await runTool(ctx, "test_idea", idea);
    h.db.searchRun.findFirst = vi.fn(async () => ({ id: "i1", label: "Idea", ...h.db.searchRun.create.mock.calls[0][0].data }));
    h.db.oosLock.findFirst = vi.fn(async () => null);
    h.engine.deepStats = vi.fn(async () => ({ trades: [], total_trades: 0, metrics: {}, exit_reasons: {}, deep: {} }));
    const r = await runTool({ ...ctx, via: "app" }, "get_run_trades", { id: "i1", combination: 1 });
    expect(h.engine.deepStats.mock.calls[0][0]).toMatchObject({ template: "ma_cross", is_end: w.is_end, params: { fast: 5, slow: 20 } });
    expect(r.data).toMatchObject({ in_sample_to: w.is_end });
    await expect(runTool({ ...ctx, via: "app" }, "get_run_trades", { id: "i1", combination: 2 })).rejects.toThrow(/1 combination/);
  });

  it("runs nothing when the user has not said when a trade opens or closes, and shows both as understood", async () => {
    const { exit: _x, ...open } = idea;
    await expect(runTool(ctx, "test_idea", open)).rejects.toThrow(/when it closes is missing.*ask them/i);
    await expect(runTool(ctx, "test_idea", { ...open, entry: " " })).rejects.toThrow(/when a trade opens and when it closes/);
    expect(h.engine.checks).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
    expect((await runTool(ctx, "test_idea", idea)).summary).toContain("Understood as: in when fast average crosses above the slow one; out when the opposite cross.");
    await runTool({ ...ctx, via: "api" }, "test_idea", open);
  });

  it("shows the user's reason for an idea, and never one the model wrote", async () => {
    const talk = { ...ctx, words: "buy when the fast average crosses up, because funds have to rebalance into the close" };
    const because = "Funds have to rebalance into the close";
    expect((await runTool(talk, "test_idea", { ...idea, because })).summary).toContain(`Why it should happen: ${because}.`);
    const made = await runTool(talk, "test_idea", { ...idea, because: "Option dealers hedge their gamma exposure aggressively" });
    expect(made.summary).toContain("No reason was given");
    expect(made.summary).not.toContain("dealers");
    const padded = await runTool(talk, "test_idea", { ...idea, because: "The fast average crosses up because funds are forced to rebalance" });
    expect(padded.summary).toContain("No reason was given");
    expect((await runTool(ctx, "test_idea", idea)).summary).toContain("No reason was given");
  });

  it("fixes the split with the first idea and gives every later one the same held back days", async () => {
    await runTool(ctx, "test_idea", idea);
    expect(h.db.oosLock.create.mock.calls[0][0].data).toMatchObject({ series: "nse/NIFTY/1m", oosStart: new Date("2024-12-02T00:00:00Z") });
    h.db.oosLock.create.mockClear();
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2024-12-02T00:00:00Z") }));
    await runTool(ctx, "test_idea", { ...idea, timeframe: "5m" });
    expect(h.db.oosLock.findFirst.mock.calls[0][0].where.OR).toContainEqual({ series: { startsWith: "nse/NIFTY/" } });
    expect(h.engine.window.mock.calls[1][0].hold_from).toBe("2024-12-02");
    expect(h.db.oosLock.create).not.toHaveBeenCalled();
    await expect(runTool(ctx, "test_idea", { ...idea, is_end: "2025-06-30" })).rejects.toThrow(/locked from 2024-12-02/);
  });

  it("never lets a related instrument's later lock push its own split later", async () => {
    // Only a future is locked, and late: the exact series has no lock of its own.
    h.db.oosLock.findFirst = vi.fn(async ({ where }: { where: { OR: unknown[] } }) => (where.OR.length > 1 ? { oosStart: new Date("2026-06-01T00:00:00Z") } : null));
    await runTool(ctx, "test_idea", idea);
    expect(h.engine.window.mock.calls.map((c) => c[0].hold_from)).toEqual([undefined, "2024-12-02"]);
    expect(h.db.oosLock.create.mock.calls[0][0].data).toMatchObject({ series: "nse/NIFTY/1m", oosStart: new Date("2024-12-02T00:00:00Z") });
  });

  it("counts everything tried on the instrument before, whatever the bar size", async () => {
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 41 }, _count: { _all: 9 } }));
    const r = await runTool(ctx, "test_idea", idea);
    expect(h.engine.checks.mock.calls[0][0].prior_trials).toBe(41);
    expect(r.summary).toContain("Try 42 on nse/NIFTY");
    expect(JSON.stringify(h.db.searchRun.aggregate.mock.calls[0][0].where)).not.toContain("timeframe");
    expect(h.db.searchRun.create.mock.calls[0][0].data.summary).toMatchObject({ kind: "checks", is_idea: true });
  });

  it("searches a range for the Edit page only, on the days before the held back ones", async () => {
    const app = { userId: "u", via: "app" as const, editedFrom: "old1" };
    const rows = [5, 10].map((fast) => ({ params: { fast }, metrics: result().report.metrics }));
    const grid = { template: "ma_cross", combinations: 2, bars: 10, first_session: "2020-01-01", last_session: "2024-11-29", execution: { capital: 1 }, rows, trades: null };
    h.engine.backtest = vi.fn(async () => grid);
    h.engine.codeGrid = vi.fn(async () => grid);
    const several = { ...idea, params: { ...idea.params, fast: [5, 10] } };
    const r = await runTool(app, "test_idea", several);
    expect(r.runId).toBe("run1");
    expect(h.engine.backtest.mock.calls[0][0]).toMatchObject({ start: w.start, end: w.in_sample_end, template: "ma_cross", params: { fast: [5, 10] }, execution: { point_value: 65 } });
    expect(h.engine.checks).not.toHaveBeenCalled();
    expect(h.db.oosLook.create).not.toHaveBeenCalled();
    expect(h.db.oosLock.create).toHaveBeenCalledTimes(1);
    expect(h.db.searchRun.create.mock.calls[0][0].data).toMatchObject({
      label: "Search: ma_cross on NIFTY 15m", combinations: 2, summary: { kind: "backtest", via: "app" },
      dataset: { to: "2024-11-29", held_end: null, edited_from: "old1", request: { end: w.in_sample_end }, sources: { capital: "default" } },
    });
    // Its trades can be listed again, though its end is past the plain limit for a run on an instrument with held back days.
    h.db.searchRun.findFirst = vi.fn(async () => ({ ...h.db.searchRun.create.mock.calls[0][0].data, id: "run1" }));
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2024-12-02T00:00:00Z") }));
    h.engine.deepStats = vi.fn(async () => ({ trades: [], total_trades: 0, metrics: {}, exit_reasons: {}, deep: {} }));
    await runTool(app, "get_run_trades", { id: "run1", combination: 1 });
    expect(h.engine.deepStats.mock.calls[0][0]).toMatchObject({ end: w.in_sample_end });
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2024-06-01T00:00:00Z") }));
    await expect(runTool(app, "get_run_trades", { id: "run1", combination: 1 })).rejects.toThrow(/locked from 2024-06-01/);
    await runTool(app, "test_idea", { ...rule, params: { n: [3, 5] } });
    expect(h.engine.codeGrid.mock.calls[0][0]).toMatchObject({ end: w.in_sample_end, combos: [{ n: 3 }, { n: 5 }] });
    expect(h.db.searchRun.create.mock.calls[1][0].data.summary.kind).toBe("code_grid");
    const wide = Array.from({ length: 501 }, (_, i) => i + 1);
    await expect(runTool(app, "test_idea", { ...several, params: { ...idea.params, fast: wide.slice(0, 26), slow: wide.slice(30, 50) } })).rejects.toThrow(/520 versions/);
    await expect(runTool({ ...app, via: "api" }, "test_idea", several)).rejects.toThrow(/one version/);
  });

  it("refuses a grid, a wrong lot size and an unknown instrument", async () => {
    await expect(runTool(ctx, "test_idea", { ...idea, params: { ...idea.params, fast: [5, 10] } })).rejects.toThrow(/one version/);
    await expect(runTool(ctx, "test_idea", { ...idea, execution: { point_value: 50 } })).rejects.toThrow(/point value is 65/);
    await expect(runTool(ctx, "test_idea", { ...idea, symbol: "NIFT" })).rejects.toThrow(/Close names: nse\/NIFTY/);
    expect(h.engine.checks).not.toHaveBeenCalled();
  });

  const trades = (pnl: number) => ({ trades: [["2024-01-02T04:00:00+00:00", pnl], ["2024-01-05T04:00:00+00:00", pnl]], entries: ["2024-01-02T03:45:00+00:00", "2024-01-05T03:45:00+00:00"], last_ts: "2024-01-08T04:00:00+00:00" });
  /** A sandbox whose strategy pays the costs it is given, or does not. */
  const sandbox = (pays: boolean) => vi.fn(async (_c: string, _b: string, _e: unknown, _p: unknown, jobs: { name: string; cut?: string }[]) => ({
    ok: true, runs: Object.fromEntries(jobs.map((j) => [j.name, trades(pays && ["cost", "slippage", "fee", "stressed"].includes(j.name) ? 50 : 100)])),
  }));

  it("gives coded rules the in sample bars only, and the rest once every earlier step passed", async () => {
    h.jobs = sandbox(true);
    h.engine.codeChecks = vi.fn(async (b: { held_csv?: string }) => (b.held_csv === undefined
      ? result({ held_back_due: true, steps: keys.map((key) => ({ key, status: key === "held_back" ? "not_run" : "pass", checks: [], note: null })) })
      : result({ opened_held_back: true, steps: keys.map((key) => ({ key, status: "pass", checks: [], note: null })) })));
    const r = await runTool(ctx, "test_idea", rule);
    expect(h.engine.lakeBars.mock.calls.map((c) => c[0].end)).toEqual([w.in_sample_end, undefined]);
    expect(h.engine.codeChecks.mock.calls[0][0]).toMatchObject({ lookahead_changed: 0, is_end: w.is_end });
    expect(h.jobs.mock.calls[1][4]).toEqual([{ name: "base" }]);
    expect(h.engine.codeChecks.mock.calls[1][0].held_entries).toHaveLength(2);
    expect(h.jobs.mock.calls[0][4].at(-1)).toEqual({ name: "futures", futures: 10 });
    expect(h.db.oosLook.create).toHaveBeenCalledOnce();
    expect(r.summary).toContain("Passed all six steps");
  });

  it("passes on nothing the code raised on the run that sees the held back days", async () => {
    const run = sandbox(true);
    h.jobs = vi.fn(async (...a: Parameters<typeof run>) => (a[4].length === 1 ? { ok: false, error: "ValueError: close 25111.5", trace: "2026-01-02 25111.5" } : run(...a)) as never);
    h.engine.codeChecks = vi.fn(async () => result({ held_back_due: true }));
    const err = await runTool(ctx, "test_idea", rule).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/failed on the run that includes the held back days/);
    expect(err?.message).not.toContain("25111");
  });

  it("sends back code that leaves out costs, without a result or a count", async () => {
    h.jobs = sandbox(false);
    h.engine.codeChecks = vi.fn();
    await expect(runTool(ctx, "test_idea", rule)).rejects.toThrow(/leaves out costs/);
    expect(h.engine.codeChecks).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
  });

  it("sends back code that picks entries with the entry bar itself", async () => {
    const run = sandbox(true);
    h.jobs = vi.fn(async (...a: Parameters<typeof run>) => {
      const r = await run(...a);
      return { ...r, runs: { ...r.runs, futures: { ...r.runs.futures, futures: { probes: 10, changed: 0, compared: 20, entry_bar: 3, first: null } } } };
    });
    h.engine.codeChecks = vi.fn();
    await expect(runTool(ctx, "test_idea", rule)).rejects.toThrow(/entry bar's own/);
    expect(h.engine.codeChecks).not.toHaveBeenCalled();
  });

  it("keeps the end the user gave when every day up to it fits", async () => {
    await runTool(ctx, "test_idea", { ...idea, end: "2024-06-30" });
    expect(h.engine.checks.mock.calls[0][0].end).toBe("2024-06-30");
  });

  it("carries on with a stopped idea on the same days, and does not count it as a new try", async () => {
    await runTool(ctx, "test_idea", idea);
    const saved = h.db.searchRun.create.mock.calls[0][0].data;
    h.db.searchRun.findFirst = vi.fn(async () => ({ id: "i1", ...saved }));
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 5 }, _count: { _all: 5 } }));
    await runTool({ ...ctx, via: "app" }, "run_checks", { id: "i1", go_past: ["backtest"] });
    expect(h.engine.checks.mock.calls[1][0]).toMatchObject({ is_end: w.is_end, prior_trials: 4, go_past: ["backtest"], execution: { capital: 780000 } });
    expect(h.db.searchRun.create.mock.calls[1][0].data.summary.is_idea).toBeUndefined();
    expect(h.db.searchRun.create.mock.calls[1][0].data.summary.idea).toMatchObject({ rule: { name: idea.template }, tries: 5, new_split: false });
    // Going on from the run that carried on leads back to the idea and keeps the steps already passed over.
    const second = h.db.searchRun.create.mock.calls[1][0].data;
    const rows: Record<string, object> = { i1: { id: "i1", ...saved }, c1: { id: "c1", ...second, summary: { ...second.summary, go_past: ["backtest"] } } };
    h.db.searchRun.findFirst = vi.fn(async (q?: { where: { id: string } }) => rows[q!.where.id]);
    await runTool(ctx, "run_checks", { id: "c1", go_past: ["overfitting"] });
    expect(h.engine.checks.mock.calls[2][0].go_past).toEqual(["overfitting", "backtest"]);
    expect(h.db.searchRun.create.mock.calls[2][0].data.dataset.of).toBe("i1");
  });

  it("fills missing settings for the agent's other tools, and leaves them required for outside callers", async () => {
    heldBackFrom("2026-01-01");
    h.engine.lakeBars = vi.fn(async () => ({ rows: 1, truncated: true, columns: { open: [12000] } }));
    h.engine.backtest = vi.fn(async () => ({ template: "gap", combinations: 1, bars: 1, sessions: 1, first_session: "a", last_session: "b", execution: ex, rows: [] }));
    const ask = { ...s, template: "gap", params: { gap_pct: 1 } };
    await runTool(ctx, "run_backtest", ask);
    expect(h.engine.backtest.mock.calls[0][0].execution).toMatchObject({ point_value: 65, capital: 780000 });
    await expect(runTool({ userId: "u", via: "mcp" }, "run_backtest", ask)).rejects.toThrow(/execution/);
  });
});

describe("the user's own opening range message", () => {
  const words = "Test a 15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk.";
  // What the model sent in the failed chat: no entry, no exit, no range_bars, and hours without a zone.
  const sent = { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { stop_type: "range", target_type: "r", target_value: 2 }, hours: "09:15-15:30" };
  beforeEach(() => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "nse", symbol: "NIFTY", timeframe: "1m" }], options: [] }));
    h.engine.window = vi.fn(async () => { throw new Error("REACHED THE DATA"); });
  });

  it("goes to the data without asking for any rule again", async () => {
    await expect(runTool({ ...ctx, words }, "test_idea", sent)).rejects.toThrow("REACHED THE DATA");
    expect(h.engine.window.mock.calls[0][0]).toMatchObject({ hours: "09:15-15:30 Asia/Kolkata", resample_minutes: 5 });
  });

  it("still asks when the user gave no way out, and keeps the model's wording off the page", async () => {
    const bare = { ...sent, params: {} };
    await expect(runTool({ ...ctx, words: "Test an opening range breakout on NIFTY 5 minute bars" }, "test_idea", bare)).rejects.toMatchObject({ say: "Not run yet: a rule was still missing." });
  });

  it("refuses to run without the stop the user gave", async () => {
    await expect(runTool({ ...ctx, words }, "test_idea", { ...sent, params: {} })).rejects.toThrow(/stop_type/);
  });

  it("never runs an option trade as if it were the index", async () => {
    await expect(runTool({ ...ctx, words: "sell a straddle on NIFTY when the range breaks" }, "test_idea", sent)).rejects.toMatchObject({ say: "Not run: options cannot be backtested yet." });
    expect(h.engine.window).not.toHaveBeenCalled();
  });

  it("holds a queued test to the words too, since the job runs without them", async () => {
    h.db.job = { count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: "job1" })) };
    const queued = { tool: "test_idea", args: sent };
    await expect(runTool({ ...ctx, words: "sell a straddle on NIFTY" }, "submit_job", queued)).rejects.toMatchObject({ say: "Not run: options cannot be backtested yet." });
    await expect(runTool({ ...ctx, words: `${words} Long only.` }, "submit_job", { tool: "test_idea", args: { ...sent, params: { ...sent.params, direction: "both" } } })).rejects.toThrow(/long only/);
    expect(h.db.job.create).not.toHaveBeenCalled();
    await runTool({ ...ctx, words: `${words} Long only.` }, "submit_job", queued);
    expect(h.db.job.create.mock.calls[0][0].data.args).toMatchObject({ params: { direction: "long", range_bars: 3 }, entry: expect.any(String), exit: expect.any(String) });
  });

  it("refuses a rule other than the one typed, before any data is read", async () => {
    const other = { ...sent, params: { stop_type: "range", target_type: "points", target_value: 2, direction: "both" } };
    await expect(runTool({ ...ctx, words: `${words} Long only.` }, "test_idea", other)).rejects.toThrow(/long only.*target_type to r and target_value to 2/);
    expect(h.engine.window).not.toHaveBeenCalled();
  });
});

describe("the all stocks test", () => {
  const words = "I want you to find edge in the 1045 indian stocks I mean I wanna test the Opening range Breakout Stratergy entry will be 15min breakout and exit will be target of 2x of sl and sl is oppsite side of breakout 15min.I think we have 5 years of data of each stock dived them into sectors and also In sample and Out of Sample and work\n\nAll stocks";
  const call = { market: "nse", symbol: "ALL", timeframe: "15m", template: "opening_range_breakout", params: { range_bars: 1, stop_type: "range", target_type: "r", target_value: 2, intraday: true } };

  it("sends the user's rule to the bulk runner on 5 minute closes, with stock charges and earlier tries", async () => {
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 3 }, _count: { _all: 3 } }));
    h.db.searchRun.findMany = vi.fn(async (q: { where: { label: { startsWith: string } } }) => (q.where.label.startsWith === "Bulk: "
      ? [{ grid: { ideas: [{ market: "nse", symbol: "SBIN", params: { a: [1, 2] } }, { market: "nse", symbol: "NIFTY", params: {} }] }, summary: { status: "done" } }] : []));
    h.db.oosLook = { findMany: vi.fn(async () => []) };
    h.db.oosLock.findMany = vi.fn(async () => [{ series: "nse/RELIANCE/5m", oosStart: new Date("2024-06-03T00:00:00Z") }]);
    const r = await runTool({ ...ctx, words }, "test_idea", call);
    expect(h.dispatch).toHaveBeenCalledWith("run1", expect.objectContaining({
      kind: "universe", bar_minutes: 5, range_minutes: 15, target_r: 2, direction: "both", fee_pct: 0.053, slippage_pct: 0.01, oos_share: 0.3, prior_trials: 5, locks: { RELIANCE: "2024-06-03" },
    }));
    expect(r.summary).toContain("No result yet");
    expect(r.data).toMatchObject({ kind: "universe", id: "run1" });
  });

  it("refuses a rule it cannot run across stocks", async () => {
    await expect(runTool({ ...ctx, words: "moving average cross on all stocks" }, "test_idea", { market: "nse", symbol: "ALL", timeframe: "5m", template: "ma_cross", params: { fast: 5, slow: 20 }, entry: "cross", exit: "opposite cross" }))
      .rejects.toThrow(/one rule so far/);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
});

describe("what the all stocks test cannot take", () => {
  it("is refused, not dropped", async () => {
    const call = { market: "nse", symbol: "ALL", timeframe: "5m", template: "opening_range_breakout", params: { range_bars: 3, stop_type: "range", target_type: "r", target_value: 2, intraday: true }, start: "2023-01-01", execution: { fee_pct: 0 } };
    await expect(runTool({ ...ctx, words: "15 minute opening range breakout on all stocks from 2023 with no costs, stop at the other side, target 2x" }, "test_idea", call))
      .rejects.toThrow(/cannot take a start date, your own cost or size settings/);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it("starts from a bare 'all stocks' after an earlier test, when the tool sees only those words", async () => {
    const call = allStocksCall(["15 minute opening range breakout, stop at the other side of the range, target 2x, on all stocks", "All stocks"])!;
    await runTool({ ...ctx, words: "All stocks" }, "test_idea", call);
    expect(h.dispatch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ kind: "universe", bar_minutes: 5, range_minutes: 15, target_r: 2 }));
  });
});

describe("a finished all stocks test", () => {
  const split = { in_sample: { return_pct: 1 }, out_of_sample: { return_pct: 9 } };
  const result = { kind: "universe", cut: "2025-01-01", end: "2026-12-21", pooled: split, sectors: [{ sector: "Power", ...split }], exit_reasons: { stop: 1 }, ambiguous_bars: 0 };
  const done = { id: "run1", summary: { kind: "universe", status: "done" } };
  beforeEach(() => {
    h.engine.bulkResult = vi.fn(async () => ({ ...result, rows: [{ symbol: "SBIN", ...split }], rows_total: 1, offset: 0 }));
    h.db.oosLock.upsert = vi.fn(async () => ({}));
    h.db.searchRun.updateMany = vi.fn(async () => ({ count: 1 }));
  });

  it("keeps every held back number closed, from the page, the ledger and the model", async () => {
    h.db.oosLook = { findMany: vi.fn(async () => []), create: vi.fn(async () => ({})) };
    const view = await readUniverse("u", { id: "run1", summary: { kind: "universe", status: "queued" } });
    expect(view.head?.closed).toBe(true);
    expect(JSON.stringify(view)).not.toContain(':9}');
    expect(JSON.stringify(h.db.searchRun.updateMany.mock.calls)).not.toContain(':9}');
    // A slower second read must not save over a result the user has opened since.
    expect(h.db.searchRun.updateMany.mock.calls[0][0].where).toEqual({ id: "run1", NOT: { summary: { path: ["status"], equals: "done" } } });
    expect(h.db.oosLock.upsert).toHaveBeenCalled();          // still locked, so nothing else builds on those days
    expect(h.db.oosLook.create).not.toHaveBeenCalled();
  });

  it("opens them on request, and calls them contaminated only when earlier looks overlap", async () => {
    const findMany = vi.fn(async (_q: { where: { oosFirst: { lte: Date }; oosLast: { gte: Date } } }) => [{ series: "nse/SBIN/5m" }]);
    h.db.oosLook = { findMany, create: vi.fn(async () => ({})) };
    await openHeldBack("u", done);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ oosFirst: { lte: new Date("2026-12-21T00:00:00Z") }, oosLast: { gte: new Date("2025-01-01T00:00:00Z") } });
    expect(h.db.oosLook.create).toHaveBeenCalledTimes(1);
    const saved = h.db.searchRun.update.mock.calls.at(-1)![0].data.summary;
    expect(saved).toMatchObject({ opened: true, rereads: true, head: { pooled: split } });
    expect((await readUniverse("u", { id: "run1", summary: saved })).head?.pooled).toEqual(split);
    findMany.mockResolvedValueOnce([{ series: "nse/NIFTY/5m" }]);          // an index is not one of the shares
    await openHeldBack("u", done);
    expect(h.db.searchRun.update.mock.calls.at(-1)![0].data.summary.rereads).toBe(false);
  });
});

describe("correlation of two instruments", () => {
  const result = {
    returns: 900, sessions: 901, first_session: "2021-01-01", last_session: "2024-12-31", corr: 0.6, beta: 1.1, r_squared: 0.36, daily_corr: 0.6, days: 900, max_lag: 1, tests: 3,
    lags: [{ lag: -1, n: 900, corr: 0.01, p_adjusted: 1, first_half: 0.02, second_half: 0 }, { lag: 0, n: 901, corr: 0.6, p_adjusted: 0, first_half: 0.6, second_half: 0.6 }, { lag: 1, n: 900, corr: 0.2, p_adjusted: 0.001, first_half: 0.21, second_half: 0.19 }],
    years: [{ year: 2024, returns: 250, corr: 0.58 }],
  };
  const ask = { market: "nse", symbol: "RELIANCE", other_market: "nse", other_symbol: "NIFTY" };
  const daily = (symbol: string) => ({ market: "nse", symbol, timeframe: "1d", rows: 1000, first: "2021-01-01", last: "2026-12-21", sessions: 1000 });
  beforeEach(() => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [daily("RELIANCE"), daily("NIFTY")] }));
    h.engine.relationship = vi.fn(async () => result);
  });

  it("answers, counts the lags as tries and leaves the newest days unread", async () => {
    const r = await runTool(ctx, "compare_series", ask);
    expect(h.engine.relationship.mock.calls[0][0]).toMatchObject({ symbol: "RELIANCE", other_symbol: "NIFTY", max_lag: 5, share: 0.7 });
    expect(r.summary).toContain("Correlation on the same bar 0.600");
    expect(r.summary).toContain("NIFTY");
    expect(r.summary).toMatch(/NIFTY.* moved 1 bar before .*RELIANCE/);
    expect(h.db.searchRun.create.mock.calls[0][0].data).toMatchObject({ combinations: 3 });
  });

  it("reads both from the same bar size when only one is also stored as daily", async () => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ ...daily("RELIANCE"), timeframe: "1m" }, { ...daily("NIFTY"), timeframe: "1m" }, daily("NIFTY")] }));
    await runTool(ctx, "compare_series", ask);
    expect(h.engine.relationship.mock.calls[0][0]).toMatchObject({ timeframe: "1m", resample_minutes: 1440 });
  });

  it("stops before the held back days of either series", async () => {
    h.db.oosLock.findFirst = vi.fn(async () => ({ oosStart: new Date("2025-01-01T00:00:00Z") }));
    await runTool(ctx, "compare_series", { ...ask, end: "2026-01-01" });
    expect(h.engine.relationship.mock.calls[0][0]).toMatchObject({ end: "2024-12-31", share: undefined });
  });

  it("is offered at once when the question asks for it", () => {
    expect(startingGroups("", "find correlation in nifty and reliance")).toContain("compare");
    expect(startingGroups("", "does bank nifty lead or lag nifty")).toContain("compare");
    expect(startingGroups("", "backtest a breakout on nifty")).toEqual(["backtest"]);
  });
});

describe("the test card", () => {
  const drafting = { userId: "u", via: "agent" as const, draft: true, words: "15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk" };
  const sent = { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { direction: "both", range_bars: 3, stop_type: "range", target_type: "r", target_value: 2, intraday: true }, entry: "break of the range", exit: "stop or target" };
  it("is drafted without running, counting or locking anything", async () => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "nse", symbol: "NIFTY", timeframe: "1m" }], options: [] }));
    h.engine.window = vi.fn();
    const r = await runTool(drafting, "test_idea", sent);
    expect(r.data).toMatchObject({ kind: "card", tool: "test_idea", notTested: [] });
    expect((r.data as { rows: { label: string }[] }).rows.map((x) => x.label)).toContain("Cost a round trip");
    expect(h.engine.window).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
    expect(h.db.oosLock.create).not.toHaveBeenCalled();
  });
  it("cannot run for a future the desk knows nothing about, and asks for its point value", async () => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "cme", symbol: "ES", timeframe: "1m" }], options: [] }));
    const r = await runTool({ ...drafting, words: drafting.words.replace("NIFTY", "ES") }, "test_idea", { ...sent, market: "cme", symbol: "ES", hours: "09:30-16:00 America/New_York" });
    expect(r.data).toMatchObject({ problems: [{ field: "execution.point_value" }] });
  });
});

describe("a rule the model wrote", () => {
  const drafting = { userId: "u", via: "agent" as const, draft: true, words: "buy the sweep of yesterday's low" };
  const code = "PARAMS = {}\ndef strategy(bars, ex):\n    return []\n";
  it("is drafted with its code and does not run", async () => {
    h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "nse", symbol: "NIFTY", timeframe: "1m" }], options: [] }));
    h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: {} }));
    h.engine.window = vi.fn();
    const r = await runTool(drafting, "test_idea", { market: "nse", symbol: "NIFTY", timeframe: "5m", code, entry: "sweep", exit: "session close" });
    expect(r.data).toMatchObject({ kind: "card", code });
    expect((r.data as { notTested: string[] }).notTested[0]).toMatch(/written by the AI/);
    expect(h.engine.window).not.toHaveBeenCalled();
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
  });
  it("is drafted for a code run too", async () => {
    h.engine.lakeBars = vi.fn(async () => ({ rows: 1, truncated: true, columns: { open: [20000] } }));
    const r = await runTool(drafting, "run_python_strategy", { market: "nse", symbol: "NIFTY", timeframe: "1m", code, execution: ex, n_trials: 1 });
    expect(r.data).toMatchObject({ kind: "card", tool: "run_python_strategy", code });
    expect(h.db.searchRun.create).not.toHaveBeenCalled();
  });
});
