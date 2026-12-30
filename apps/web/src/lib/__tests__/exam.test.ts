import { beforeEach, describe, expect, it, vi } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any */
const h = vi.hoisted(() => ({ engine: {} as Record<string, any>, db: {} as Record<string, any>, turn: Promise.resolve() as Promise<unknown>, jobs: null as any }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
// The real one holds a row per key, so the second call starts after the first has finished.
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => Promise<unknown>) => { const p = h.turn.then(fn, fn); h.turn = p.catch(() => null); return p; } }));
vi.mock("@/lib/codeRunner", () => ({ runPythonJobs: (...a: unknown[]) => h.jobs(...a) }));
vi.mock("@/lib/bulk", () => ({}));
vi.mock("../research/jobs", () => ({ scheduleDrain: vi.fn() }));
// The chat agent's read, and the later bias, overnight and crossover studies, left Nifty no unseen days (tested below on the real
// list). The exam itself is tested on the list without them, so that it has days to open.
vi.mock("../research/studies", async (original) => {
  const real = await original<typeof import("../research/studies")>();
  return { STUDIES: real.STUDIES.filter((s) => !s.what.startsWith("Read by the site's chat agent") && !["docs/BIAS_SWEEP.md", "docs/OVERNIGHT.md", "docs/TRIPLE_EMA.md"].includes(s.source)) };
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evidenceFromRun } from "../runEvidence";
import { allSeen, examChoices, freezeIdea, seenPage, sitExam, sitFrozen, waited } from "../research/exam";
import { counts, daysLeft, passOdds, seenList, unseen, type Seen } from "../research/seenDays";
import { STUDIES } from "../research/studies";

const NOW = "2026-12-24T07:00:00Z";
const at = (d: string) => new Date(`${d}T00:00:00Z`);
const keys = ["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"];
const metrics = { total_trades: 10, win_rate: 50, profit_factor: 1.3, sharpe: 2, return_pct: 5, max_drawdown_pct: 1, trades_per_day: 1, net_pnl: 5 };
const run = (id: string, template: string, symbol: string, o: { market?: string; start?: string; is_end?: string; passed?: number; params?: object; code?: string } = {}) => ({
  id, userId: "u", label: `Idea: ${template} on ${symbol} 5m`, note: null, createdAt: at("2026-12-24"), grid: {},
  dataset: {
    market: o.market ?? (symbol === "SENSEX" ? "bse" : "nse"), symbol, timeframe: "1m", start: o.start ?? "2020-01-01", is_end: o.is_end ?? "2024-11-14",
    request: { market: o.market ?? (symbol === "SENSEX" ? "bse" : "nse"), symbol, timeframe: "1m", resample_minutes: 5, start: o.start ?? "2020-01-01", ...(o.code ? { code: o.code } : { template }), params: o.params ?? { a: 1 } },
  },
  summary: {
    kind: "checks", idea: {}, params: o.params ?? { a: 1 }, combination: 1, combinations: 1, execution: { capital: 1, days_per_year: 252 }, report: { metrics, dsr: 1, pbo: null, n_trials: 1 },
    steps: keys.map((key, i) => ({ key, status: i < (o.passed ?? 1) ? "pass" : "not_run", checks: [], note: null })), opened_held_back: false,
  },
});
/** What production held on 24 Dec 2026: the opening range backtest of 22 Dec and the band fades of 24 Dec. */
const history = () => [
  { id: "orb", userId: "u", label: "Backtest: opening_range_breakout on NIFTY 1m", note: null, createdAt: at("2026-12-22"), grid: {}, summary: { kind: "backtest", rows: [] },
    dataset: { market: "nse", symbol: "NIFTY", timeframe: "1m", from: "2025-12-22", to: "2026-12-18", end: "2026-12-21", request: { template: "opening_range_breakout" } } },
  run("bf-nifty", "band_fade", "NIFTY"),
  run("bf-bank", "band_fade", "BANKNIFTY", { start: "2023-12-26", is_end: "2026-01-28" }),
  run("bf-sensex", "band_fade", "SENSEX", { start: "2023-12-26", is_end: "2026-01-29" }),
];

const weekdays = (first: string, last: string) => {
  const out: string[] = [];
  for (let t = +at(first); t <= +at(last); t += 86_400_000) if (![0, 6].includes(new Date(t).getUTCDay())) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

let runs: any[], looks: any[], exams: any[], verdict: "pass" | "fail";
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  h.turn = Promise.resolve();
  runs = [...history(), run("ready", "gap", "NIFTY", { passed: 5 })]; looks = []; exams = []; verdict = "pass";
  const byIdea = ({ where }: any) => exams.filter((e) => (!where.idea || e.idea === where.idea) && (!where.id || e.id === where.id) && (!where.status || e.status === where.status));
  Object.assign(h.db, {
    searchRun: { findFirst: vi.fn(async ({ where }) => runs.find((r) => r.id === where.id && r.userId === where.userId) ?? null), findMany: vi.fn(async () => runs), create: vi.fn(({ data }) => () => { runs.push({ note: null, createdAt: new Date(), ...data }); }) },
    oosLook: { findMany: vi.fn(async () => looks), create: vi.fn(({ data }) => () => { looks.push({ createdAt: new Date(), ...data }); }) },
    oosLock: { findMany: vi.fn(async () => [["nse/NIFTY/1m", "2024-11-18"], ["nse/BANKNIFTY/1m", "2026-01-29"], ["bse/SENSEX/1m", "2026-01-30"]].map(([series, d]) => ({ series, oosStart: at(d) }))) },
    finalExam: {
      findMany: vi.fn(async (q) => byIdea(q)), findFirst: vi.fn(async (q) => byIdea(q)[0] ?? null), findUnique: vi.fn(async (q) => byIdea(q)[0] ?? null),
      create: vi.fn(({ data }) => { const add = () => { exams.push({ id: `e${exams.length}`, createdAt: new Date(), lastDay: null, resultId: null, ...data }); }; return data.status === "waiting" ? add() : add; }),
      update: vi.fn(({ where, data }) => () => { Object.assign(exams.find((e) => e.id === where.id), data); }),
    },
    $transaction: vi.fn(async (all: (() => void)[]) => all.forEach((f) => f())),
  });
  for (const k of Object.keys(h.engine)) delete h.engine[k];
  h.engine.days = vi.fn(async ({ spans, start }) => ({ last: null, spans: spans.map((s: any) => {
    const days = weekdays(s.first, s.last);
    return days.length ? { first: days[0], last: days.at(-1), sessions: days.length, from: `${days[0]}T03:45:00Z`, until: null, start: start ?? "2020-01-01", days } : { first: null, last: null, sessions: 0 };
  }) }));
  h.engine.exam = vi.fn(async (b) => ({ first: b.first, last: b.last, sessions: weekdays(b.first, b.last).length, status: verdict, checks: [], note: null, metrics, market: null, trades: [TRADE] }));
});

const FRESH = { first: "2025-01-01", last: "2025-07-09" };   // the put selling study showed 18 Nov to 31 Dec 2024
const TRADE = { session: "2025-01-02", entry: "2025-01-02T04:00:00+00:00", exit: "2025-01-02T05:00:00+00:00", pnl: 300, mae: -90, mfe: 330, carried: false };

describe("the days nobody has seen", () => {
  it("leaves Nifty 15 Nov 2024, then 1 Jan to 9 Jul 2025, and the few days after the last run", async () => {
    const left = daysLeft(await allSeen("u"), { market: "nse", symbol: "NIFTY", rule: "gap" }, "2024-11-15", "2026-12-23", false).left;
    expect(left).toEqual([{ first: "2024-11-15", last: "2024-11-17" }, FRESH, { first: "2026-12-23", last: "2026-12-23" }]);
  });

  it("has no Nifty day left once the chat agent's read is counted: none until days after 24 Dec 2026", async () => {
    const real = await vi.importActual<typeof import("../research/studies")>("../research/studies");
    const seen = seenList([], [], real.STUDIES);
    const left = daysLeft(seen, { market: "nse", symbol: "NIFTY", rule: "gap" }, "2024-11-18", "2027-01-08", false).left;
    expect(left).toEqual([{ first: "2026-12-25", last: "2027-01-08" }]);
  });

  it("leaves a band fade none there, because the wrong-rule runs on Bank Nifty and Sensex showed those days", async () => {
    const left = daysLeft(await allSeen("u"), { market: "nse", symbol: "NIFTY", rule: "band_fade" }, "2024-11-15", "2026-12-23", false).left;
    expect(left).toEqual([{ first: "2026-12-23", last: "2026-12-23" }]);
  });

  it("asks about a rule in code on a related index, and never about another market", () => {
    const s = (instrument: string, rule: string | null): Seen => ({ instrument, rule, first: "2025-01-01", last: "2025-02-01", what: "" });
    const nifty = { market: "nse", symbol: "NIFTY", rule: "gap" };
    expect(counts(s("nse/BANKNIFTY", "code"), nifty)).toBe("ask");
    expect(counts(s("nse/BANKNIFTY", "gap"), { ...nifty, rule: "code" })).toBe("ask");
    expect(counts(s("nse/BANKNIFTY", "gap"), { ...nifty, symbol: "NIFTY_FUT_2026-01-27" })).toBe("seen");
    expect(counts(s("nse/BANKNIFTY", "ma_cross"), nifty)).toBeNull();
    expect(counts(s("nse/BANKNIFTY", null), nifty)).toBeNull();
    expect(counts(s("binance/BTCUSDT", "gap"), nifty)).toBeNull();
    expect(counts(s("nse/NIFTY", null), nifty)).toBe("seen");
    expect(counts(s("nse/*", "code"), { ...nifty, symbol: "RELIANCE" })).toBe("seen");
    expect(counts(s("nse/*", "code"), nifty)).toBeNull();
  });

  it("cuts seen spans out of a stretch, whatever their order", () => {
    const seen = [{ first: "2025-03-01", last: "2025-03-31" }, { first: "2024-01-01", last: "2025-01-10" }, { first: "2025-03-10", last: "2025-03-12" }];
    expect(unseen("2025-01-01", "2025-04-30", seen)).toEqual([{ first: "2025-01-11", last: "2025-02-28" }, { first: "2025-04-01", last: "2025-04-30" }]);
    expect(unseen("2025-01-01", "2025-04-30", [{ first: "0000-01-01", last: "9999-12-31" }])).toEqual([]);
    expect(unseen("2025-01-01", "2024-12-31", [])).toEqual([]);
  });

  it("names a page in docs for every study outside the site", () => {
    for (const s of STUDIES) { expect(readFileSync(join(process.cwd(), "../..", s.source), "utf8").length).toBeGreaterThan(0); expect(s.first < s.last).toBe(true); }
  });

  it("gives the three indices one split on the seen days page", async () => {
    const page = await seenPage("u");
    expect(page.map((x) => [x.key, x.from])).toEqual([["bse/SENSEX", "2024-11-18"], ["nse/BANKNIFTY", "2024-11-18"], ["nse/NIFTY", "2024-11-18"]]);
    expect(page[2].left[0]).toEqual(FRESH);
  });

  it("works out the odds of the plan's table", () => {
    const rounded = (n: number) => [0, 1, 2, 3].map((s) => Math.round(passOdds(s, n)));
    expect(rounded(160)).toEqual([5, 20, 48, 77]);
    expect(rounded(519)).toEqual([5, 42, 89, 100]);
  });
});

describe("the final exam", () => {
  const sit = (o: object = {}) => sitExam("u", { runId: "ready", first: "2025-01-01", last: "2025-07-09", different: false, ...o });

  it("shows what fits before any result, and reads no price for it", async () => {
    const c = await examChoices("u", "ready", false);
    expect(c.unseen).toMatchObject([FRESH]);
    expect(c.looks).toEqual([]);
    expect(c.waits.map((w) => w.days)).toEqual([63, 126, 252, 378]);
    expect(h.engine.exam).not.toHaveBeenCalled();
    expect(looks).toEqual([]);
  });

  it("says before the exam that a futures rule can hold past some firms' closing time", async () => {
    expect((await examChoices("u", "ready", false)).late).toBeNull();
    runs.push(run("fut", "gap", "NQ", { passed: 5, market: "cme" }));
    expect((await examChoices("u", "fut", false)).late).toBe("16:00");
  });

  it("keeps the result, marks the days as seen and fills the out of sample gate", async () => {
    const id = await sit();
    const r = runs.find((x) => x.id === id);
    expect(r).toMatchObject({ combinations: 0, dataset: { of: "ready", exam_of: "ready" }, summary: { exam: { source: "unseen", ...FRESH }, opened_held_back: true, seen_before: 0 } });
    expect(r.summary.is_idea).toBeUndefined();
    expect(r.summary.steps[5].status).toBe("pass");
    expect(exams).toMatchObject([{ source: "unseen", status: "pass", resultId: id }]);
    expect(looks).toMatchObject([{ series: "nse/NIFTY/1m", oosFirst: at("2025-01-01"), oosLast: at("2025-07-09"), rule: "gap" }]);
    expect(evidenceFromRun(r)).toMatchObject({ validation: { oos: "untouched" } });
    // The next idea finds those days gone.
    runs.push(run("later", "ma_cross", "NIFTY", { passed: 5 }));
    expect((await examChoices("u", "later", false)).unseen).toEqual([]);
  });

  it("uses the days once when two ideas press together", async () => {
    runs.push(run("other", "ma_cross", "NIFTY", { passed: 5 }));
    const r = await Promise.allSettled([sit(), sit({ runId: "other" }), sit()]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    expect(h.engine.exam).toHaveBeenCalledOnce();
    expect(looks).toHaveLength(1);
  });

  it("uses no days when the run fails or cannot be stored", async () => {
    h.engine.exam = vi.fn(async () => { throw new Error("engine down"); });
    await expect(sit()).rejects.toThrow("engine down");
    h.engine.exam = vi.fn(async (b) => ({ first: b.first, last: b.last, sessions: 160, status: "pass", checks: [], note: null, metrics, market: null }));
    h.db.$transaction = vi.fn(async () => { throw new Error("database down"); });
    await expect(sit()).rejects.toThrow("database down");
    expect([looks.length, exams.length]).toEqual([0, 0]);
  });

  it("gives a failed rule no second exam, on any days, with any costs", async () => {
    verdict = "fail";
    expect(evidenceFromRun(runs.find((r) => r.id === "x") ?? { id: "x", summary: runs.length && (await sit(), runs.at(-1).summary) })).toMatchObject({ validation: { oos: "fail" } });
    const again: any = run("again", "gap", "NIFTY", { passed: 5 });
    again.summary.execution = { capital: 9, cost_per_contract: 0, days_per_year: 252 };
    runs.push(again, run("changed", "gap", "NIFTY", { passed: 5, params: { a: 2 } }));
    await expect(examChoices("u", "again", false)).rejects.toThrow(/already failed/);
    await expect(freezeIdea("u", "again", 63)).rejects.toThrow(/already failed/);
    await expect(freezeIdea("u", "changed", 63)).resolves.toBeUndefined();
  });

  it("takes only days it offered, from the user who owns the run, after steps 1 to 5", async () => {
    await expect(sit({ last: "2025-07-10" })).rejects.toThrow(/no longer unseen/);
    await expect(sitExam("someone", { runId: "ready", ...FRESH, different: false })).rejects.toThrow();
    runs.push(run("early", "gap", "NIFTY", { passed: 3 }));
    await expect(sit({ runId: "early" })).rejects.toThrow(/Steps 1 to 5/);
    expect(h.engine.exam).not.toHaveBeenCalled();
  });

  it("offers a band fade a look at days Nifty itself showed, never at days still fresh for other rules", async () => {
    runs.push(run("bf", "band_fade", "NIFTY", { passed: 5, params: { mult: 2 } }));
    const c = await examChoices("u", "bf", false);
    expect(c.unseen).toEqual([]);
    expect(c.looks).toMatchObject([{ first: "2024-11-18", last: "2024-12-31" }, { first: "2025-07-10", last: "2026-12-22" }]);
    const id = await sitExam("u", { runId: "bf", first: "2025-07-10", last: "2026-12-22", different: false });
    const r = runs.find((x) => x.id === id);
    expect(r.summary.steps[5]).toMatchObject({ status: "contaminated" });
    expect(evidenceFromRun(r)).toMatchObject({ validation: { oos: "contaminated" } });
    expect(exams).toEqual([]);
    expect((await examChoices("u", "ready", false)).unseen).toHaveLength(1);
  });

  it("counts days shown by code on Bank Nifty as seen until the user says the rule is different, and keeps their word", async () => {
    runs.push(run("bank", "own rule", "BANKNIFTY", { code: "x", is_end: "2025-12-31" }));
    expect((await examChoices("u", "ready", false)).unseen).toEqual([]);
    await expect(sit()).rejects.toThrow(/no longer unseen/);
    const id = await sit({ different: true });
    expect(runs.find((x) => x.id === id).summary.exam.different).toEqual(["Idea: own rule on BANKNIFTY 5m (nse/BANKNIFTY)"]);
  });

  it("runs code up to the last exam day and passes on nothing it raised there", async () => {
    runs.push(run("code", "own rule", "NIFTY", { code: "def strategy(): pass", passed: 5 }));
    h.engine.lakeBars = vi.fn(async () => ({ rows: 1, truncated: false, columns: { ts: [], session_date: [] } }));
    let n = 0;
    h.jobs = vi.fn(async () => (n++ ? { ok: false, error: "ValueError: close 25111.5", trace: "25111.5" } : { ok: true, runs: { base: { trades: [], entries: [] } } }));
    const e: Error = await sit({ runId: "code", different: true }).then(() => null as never, (x) => x);
    expect(e.message).toMatch(/days are not used up/);
    expect(e.message).not.toContain("25111");
    expect(looks).toEqual([]);
  });
});

describe("days after an idea is frozen", () => {
  it("waits for exactly the days asked for, then sits once on them", async () => {
    await expect(freezeIdea("u", "ready", 7)).rejects.toThrow(/lengths shown/);
    await freezeIdea("u", "ready", 63);
    await expect(freezeIdea("u", "ready", 63)).rejects.toThrow(/already frozen/);
    expect(exams[0]).toMatchObject({ source: "new_days", status: "waiting", days: 63, firstDay: at("2026-12-25") });
    expect(await waited("u", "e0")).toEqual({ have: 0, days: 63 });
    await expect(sitFrozen("u", "e0")).rejects.toThrow(/0 of 63/);
    vi.setSystemTime(new Date("2027-06-01T07:00:00Z"));
    // Another idea already used the same days. A frozen rule cannot have been shaped by them.
    looks.push({ series: "nse/NIFTY/1m", oosFirst: at("2026-12-25"), oosLast: at("2027-05-01"), label: "x", rule: "gap", createdAt: new Date() });
    const id = await sitFrozen("u", "e0");
    const asked = h.engine.exam.mock.calls[0][0];
    expect(weekdays(asked.first, asked.last)).toHaveLength(63);
    expect(asked.first).toBe("2026-12-25");
    expect(runs.find((r) => r.id === id).summary.exam).toMatchObject({ source: "new_days", frozen: "2026-12-24" });
    await expect(sitFrozen("u", "e0")).rejects.toThrow(/Its result stays/);
  });
});

it("is reached only from the signed in user's own actions", () => {
  const root = join(process.cwd(), "src");
  const users = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && /\b(sitExam|sitFrozen|freezeIdea|startExam|startFrozen|engine\.(exam|codeExam|storeStockExam)|runCodeExam|sitStocks|startStocks|stockProgress|stocksSoFar|restartStocks)\b/.test(readFileSync(join(root, f), "utf8")));
  expect(users.sort()).toEqual(["app/examActions.ts", "components/ExamPanel.tsx", "lib/research/exam.ts", "lib/research/ideaCode.ts", "lib/research/stockExam.ts"]);
});

it("keeps deleted runs and their labels on the list", () => {
  const [s] = seenList([{ ...history()[1], note: "Wrong rule", deletedAt: new Date() } as any], [], []);
  expect(s).toMatchObject({ instrument: "nse/NIFTY", rule: "band_fade", last: "2024-11-14", note: "Wrong rule" });
});

describe("the trades of an exam", () => {
  it("are kept with the exam, at one contract, for Prop sim", async () => {
    (runs.at(-1)!.summary as any).execution.contracts = 3;
    await sitExam("u", { runId: "ready", first: "2025-01-01", last: "2025-07-09", different: false });
    expect(exams[0].trades).toEqual({ bar: 5, rows: [{ session: "2025-01-02", entry: TRADE.entry, exit: TRADE.exit, pnl: 100, mae: -30, mfe: 110 }] });
    expect(JSON.stringify(runs.at(-1)!.summary)).not.toContain(TRADE.entry);
  });
});
