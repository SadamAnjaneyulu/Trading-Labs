import { beforeEach, describe, expect, it, vi } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any */
const h = vi.hoisted(() => ({ engine: {} as Record<string, any>, db: {} as Record<string, any>, turn: Promise.resolve() as Promise<unknown>, dispatch: null as any, state: null as any }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => Promise<unknown>) => { const p = h.turn.then(fn, fn); h.turn = p.catch(() => null); return p; } }));
vi.mock("@/lib/codeRunner", () => ({ runPythonJobs: vi.fn() }));
vi.mock("@/lib/bulk", () => ({ dispatchBulk: (...a: unknown[]) => h.dispatch(...a), bulkRunState: (...a: unknown[]) => h.state(...a) }));
vi.mock("../research/jobs", () => ({ scheduleDrain: vi.fn() }));

import { evidenceFromRun } from "../runEvidence";
import { examState } from "../research/exam";
import { shownBy, stocksLeft, type Seen } from "../research/seenDays";
import { cannotSit, draw, restartStocks, sitStocks, stockChoice, stockProgress } from "../research/stockExam";
import { verdict } from "../runView";

const at = (d: string) => new Date(`${d}T00:00:00Z`);
const keys = ["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"];
const metrics = { total_trades: 900, win_rate: 50, profit_factor: 1.3, sharpe: 2, return_pct: 5, max_drawdown_pct: 1, trades_per_day: 1, net_pnl: 5 };
const P = { range_bars: 3, direction: "both", stop_type: "range", stop_value: 0, target_type: "r", target_value: 2, intraday: true };
const run = (id: string, template = "opening_range_breakout", params: object = P, isEnd = "2024-11-14") => ({
  id, userId: "u", label: `Idea: ${template} on NIFTY 5m`, note: null, createdAt: at("2026-12-24"), grid: {},
  dataset: { market: "nse", symbol: "NIFTY", timeframe: "1m", start: "2020-01-01", is_end: isEnd, request: { market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 5, start: "2020-01-01T00:00:00Z", template, params } },
  summary: { kind: "checks", idea: {}, params, combination: 1, combinations: 1, execution: { capital: 1, days_per_year: 252, intrabar: "stop_first" }, report: { metrics, dsr: 1, pbo: null, n_trials: 1 }, steps: keys.map((key, i) => ({ key, status: i < 5 ? "pass" : "not_run", checks: [], note: null })), opened_held_back: false },
});
const POOL = Array.from({ length: 120 }, (_, i) => `S${String(i).padStart(3, "0")}`);
const DAYS = { first: "2024-11-18", last: "2026-12-21" };
const press = { runId: "a", ...DAYS, different: false };

let runs: any[], looks: any[], exams: any[], result: any;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-24T07:00:00Z"), toFake: ["Date"] });
  h.turn = Promise.resolve();
  runs = [run("a"), run("b", "opening_range_breakout", { ...P, target_value: 3 }), run("g", "gap", { gap_pct: 0.5, mode: "fade", direction: "both", stop_type: "none", stop_value: 0, target_type: "none", target_value: 0, intraday: true })];
  looks = []; exams = []; result = null;
  h.dispatch = vi.fn(async () => {}); h.state = vi.fn(async () => ({ status: "in_progress", conclusion: null }));
  const match = ({ where = {} }: any) => exams.filter((e) => ["idea", "id", "status", "source", "userId"].every((k) => !where[k] || e[k] === where[k]));
  const tx = {
    searchRun: { findFirst: vi.fn(async ({ where }) => runs.find((r) => r.id === where.id && r.userId === where.userId) ?? null), findMany: vi.fn(async () => runs), create: vi.fn(async ({ data }) => { runs.push({ note: null, createdAt: new Date(), ...data }); }) },
    oosLook: { findMany: vi.fn(async () => looks), createMany: vi.fn(async ({ data }) => { looks.push(...data.map((d: any) => ({ createdAt: new Date(), ...d }))); }) },
    finalExam: {
      findMany: vi.fn(async (q) => match(q)), findFirst: vi.fn(async (q) => match(q)[0] ?? null),
      create: vi.fn(async ({ data }) => { if (exams.some((e) => e.idea === data.idea && e.source === data.source)) throw new Error("unique"); exams.push({ createdAt: new Date(), resultId: null, ...data }); }),
      delete: vi.fn(async ({ where }) => { exams = exams.filter((e) => e.id !== where.id); }),
      updateMany: vi.fn(async (q) => { const m = match(q); m.forEach((e) => Object.assign(e, q.data)); return { count: m.length }; }),
    },
  };
  Object.assign(h.db, tx, { $transaction: vi.fn(async (fn: any) => fn(tx)) });
  Object.assign(h.engine, {
    stockPool: vi.fn(async () => ({ stocks: POOL, ranked: 1000, ranked_from: "2023-01-01", ranked_to: "2023-12-31", ...DAYS })),
    storeStockExam: vi.fn(async () => ({ stored: true })),
    days: vi.fn(async ({ spans }) => ({ last: null, spans: spans.map((s: any) => ({ first: s.first, last: s.last, sessions: 517 })) })),
    bulkResult: vi.fn(async () => result),
  });
});

const finish = (status: "pass" | "fail") => {
  result = { kind: "stock_exam", run_id: "x", rows_total: 50, offset: 0, first: DAYS.first, last: DAYS.last, sessions: 517, status, checks: [], note: null, metrics, market: null, rows: exams[0].stocks.map((symbol: string) => ({ symbol, trades: 18, days: 517, return_pct: 1, note: null })) };
};

describe("who can sit it", () => {
  const x = (p: object, o: object = {}) => ({ template: "gap", series: { market: "nse", symbol: "NIFTY", timeframe: "1m" }, result: { params: { ...P, ...p } }, ...o });
  it("refuses points, overnight rules, code and other markets, and says why", () => {
    expect(cannotSit(x({}))).toBeNull();
    expect(cannotSit(x({ stop_type: "points" }))).toMatch(/points/);
    expect(cannotSit(x({ target_type: "points" }))).toMatch(/points/);
    expect(cannotSit(x({ intraday: false }))).toMatch(/splits/);
    expect(cannotSit(x({}, { template: undefined }))).toMatch(/code/);
    expect(cannotSit(x({}, { series: { market: "cme", symbol: "MNQ", timeframe: "1m" } }))).toMatch(/Indian/);
  });

  it("starts after the days the idea was built on", async () => {
    runs.push(run("late", "band_fade", P, "2026-01-28"));
    expect((await stockChoice("u", "late", false)).option!.first).toBe("2026-01-29");
    expect((await stockChoice("u", "a", false)).option).toMatchObject({ ...DAYS, sessions: 517, unopened: 120, year: "2023", fee_pct: 0.053, slippage_pct: 0.01 });
  });

  it("does not hide the other exams when the store does not answer", async () => {
    h.engine.stockPool = vi.fn(async () => { throw new Error("The quant engine is not reachable."); });
    expect(await stockChoice("u", "a", false)).toMatchObject({ option: null, why: "The quant engine is not reachable." });
  });
});

describe("the draw", () => {
  it("gives every name the same chance and never the same one twice", () => {
    const count = new Map(POOL.map((s) => [s, 0]));
    for (let i = 0; i < 4000; i++) { const d = draw(POOL, 30); expect(new Set(d).size).toBe(30); d.forEach((s) => count.set(s, count.get(s)! + 1)); }
    // 1,000 each is expected, with a spread of 27.
    expect(Math.min(...count.values())).toBeGreaterThan(860);
    expect(Math.max(...count.values())).toBeLessThan(1140);
    expect(POOL[0]).toBe("S000");
  });

  it("is stored with the rule before anything runs, and GitHub is told the id only", async () => {
    await sitStocks("u", press);
    const [id, spec] = h.engine.storeStockExam.mock.calls[0];
    expect(exams[0]).toMatchObject({ id, idea: "stocks/opening_range_breakout", status: "running", stocks: spec.stocks, days: 517 });
    expect(spec).toMatchObject({ template: "opening_range_breakout", params: P, resample_minutes: 5, hours: "09:15-15:30 Asia/Kolkata", start: "2020-01-01T00:00:00Z", ...DAYS, intrabar: "stop_first", rule_mode: "all" });
    expect(spec.stocks).toHaveLength(50);
    expect(h.dispatch.mock.calls).toEqual([[id, { kind: "stock_exam", run_id: id }]]);
    expect(h.db.finalExam.create.mock.invocationCallOrder[0]).toBeLessThan(h.dispatch.mock.invocationCallOrder[0]);
  });

  it("leaves out every stock a run, a study or another exam has opened", async () => {
    looks.push({ series: `nse/${POOL[3]}/1m`, rule: "ma_cross", oosFirst: at("2025-01-01"), oosLast: at("2025-02-01"), label: "x", createdAt: at("2026-01-01") });
    looks.push({ series: `nse/${POOL[4]}/1m`, rule: "ma_cross", oosFirst: at("2024-01-01"), oosLast: at("2024-02-01"), label: "older days", createdAt: at("2026-01-01") });
    runs.push({ id: "p", userId: "u", label: "Time profile", note: null, createdAt: at("2026-12-20"), grid: {}, dataset: { market: "nse", symbol: POOL[5], timeframe: "1m" }, summary: { kind: "time_profile" } });
    expect((await stockChoice("u", "a", false)).option!.unopened).toBe(118);
    await sitStocks("u", press);
    expect(exams[0].stocks).not.toContain(POOL[3]);
    expect(exams[0].stocks).not.toContain(POOL[5]);
    const c = await stockChoice("u", "g", false);
    expect(c.option!.unopened).toBe(68);
    await sitStocks("u", { ...press, runId: "g" });
    expect(exams[1].stocks.filter((s: string) => exams[0].stocks.includes(s))).toEqual([]);
  });

  it("finds none when the all stocks test was opened", () => {
    const s = (instrument: string, rule: string | null): Seen => ({ instrument, rule, first: "2025-01-01", last: "2025-02-01", what: "" });
    expect(stocksLeft([s("nse/*", "gap")], "band_fade", POOL, [], DAYS.first, DAYS.last)).toMatchObject({ same: [], fresh: [] });
    expect(stocksLeft([s("nse/*", "gap")], "gap", POOL, [], DAYS.first, DAYS.last).same).toHaveLength(1);
    const index = stocksLeft([s("nse/NIFTY", "gap"), s("bse/SENSEX", "gap"), s("binance/BTCUSDT", "gap")], "gap", POOL, [], DAYS.first, DAYS.last);
    expect(index.index).toHaveLength(2);
    expect(index).toMatchObject({ same: [], ask: [] });
    expect(index.fresh).toHaveLength(120);
  });

  it("asks about a rule in code on a stock", async () => {
    looks.push({ series: "nse/S001/1m", rule: "code", oosFirst: at("2025-01-01"), oosLast: at("2025-02-01"), label: "x", createdAt: at("2026-01-01") });
    const c = await stockChoice("u", "a", false);
    expect(c.option).toBeNull();
    expect(c.ask).toHaveLength(1);
    await expect(sitStocks("u", press)).rejects.toThrow(/same kind/);
    await sitStocks("u", { ...press, different: true });
    expect(exams[0].different).toEqual(["x (nse/S001)"]);
  });
});

describe("one exam for each kind of rule", () => {
  it("refuses a changed version, and two presses at once start one", async () => {
    const both = await Promise.allSettled([sitStocks("u", press), sitStocks("u", { ...press, runId: "b" })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(exams).toHaveLength(1);
    expect((await stockChoice("u", "b", false)).why).toMatch(/has had its stock exam/);
    expect(await examState("u", runs[1])).toMatchObject([{ source: "stocks", of: "opening_range_breakout on NIFTY 5m" }]);
  });

  it("uses nothing when GitHub refuses, or when the days moved since they were shown", async () => {
    h.dispatch = vi.fn(async () => { throw new Error("GitHub refused to start the run (HTTP 403)."); });
    await expect(sitStocks("u", press)).rejects.toThrow(/403.*Nothing was used/);
    await expect(sitStocks("u", { ...press, last: "2026-12-20" })).rejects.toThrow(/New days/);
    expect(exams).toEqual([]);
    expect(looks).toEqual([]);
  });

  it("is refused to a rule that failed on its own instrument, and to another user", async () => {
    await expect(sitStocks("other", press)).rejects.toThrow();
    exams.push({ id: "own", userId: "u", idea: "?", source: "unseen", status: "fail", runId: "a", createdAt: new Date(), stocks: [] });
    const all = h.db.finalExam.findMany;
    h.db.finalExam.findMany = vi.fn(async (q: any) => (q.where.idea && !q.where.idea.startsWith("stocks/") ? exams : all(q)));
    await expect(sitStocks("u", press)).rejects.toThrow(/already failed/);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
});

describe("the result", () => {
  it("is stored once, with the days marked as seen on its 50 stocks alone", async () => {
    await sitStocks("u", press);
    const id = exams[0].id;
    expect(await stockProgress("u", id)).toEqual({ resultId: null, failed: false, state: "Running on GitHub (in progress)." });
    expect(looks).toEqual([]);
    finish("pass");
    const [one, two] = await Promise.all([stockProgress("u", id), stockProgress("u", id)]);
    expect(one.resultId).toBe(two.resultId);
    expect(exams[0]).toMatchObject({ status: "pass", resultId: one.resultId });
    expect(runs.filter((r) => r.label.startsWith("Final exam on 50 stocks"))).toHaveLength(1);
    expect(looks).toHaveLength(50);
    expect(looks[0]).toMatchObject({ rule: "opening_range_breakout", series: `nse/${exams[0].stocks[0]}/1m` });
    await expect(stockProgress("other", id)).rejects.toThrow();
  });

  it("neither passes nor fails the idea on Nifty, adds no try and fills no gate", async () => {
    await sitStocks("u", press);
    finish("fail");
    const { resultId } = await stockProgress("u", exams[0].id);
    const stored = runs.find((r) => r.id === resultId);
    expect(stored.combinations).toBe(0);
    expect(shownBy(stored)).toEqual([]);
    expect(evidenceFromRun(stored)).toHaveProperty("error");
    expect(verdict(stored.summary)).toMatchObject({ bad: true });
    expect(verdict({ ...stored.summary, status: "pass" })!.text).toMatch(/not a pass on the instrument/);
    expect((await examState("u", runs[0]))!.filter((e) => e.source !== "stocks")).toEqual([]);
  });

  it("runs a broken exam again with the same stocks, and only a broken one", async () => {
    await sitStocks("u", press);
    const id = exams[0].id, stocks = [...exams[0].stocks];
    await expect(restartStocks("u", id)).rejects.toThrow(/not broken/);
    h.state = vi.fn(async () => ({ status: "completed", conclusion: "failure" }));
    expect((await stockProgress("u", id)).failed).toBe(true);
    await restartStocks("u", id);
    expect(h.dispatch).toHaveBeenCalledTimes(2);
    expect(h.engine.storeStockExam).toHaveBeenCalledTimes(1);
    expect(exams[0].stocks).toEqual(stocks);
  });
});
