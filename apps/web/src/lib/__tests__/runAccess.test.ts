import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

type Fake = Mock<(...a: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = vi.hoisted(() => ({ engine: {} as Record<string, Fake>, db: {} as Record<string, Record<string, Fake>>, dispatch: null as unknown as Fake }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));
vi.mock("@/lib/codeRunner", () => ({}));
vi.mock("@/lib/bulk", () => ({ dispatchBulk: (...a: unknown[]) => h.dispatch(...a), bulkRunState: vi.fn() }));
vi.mock("../research/jobs", () => ({ scheduleDrain: vi.fn() }));

import { stepsNote } from "../agentHistory";
import { makeToolRunner } from "../agentTools";
import { chatAccess, openRequest, readsRuns } from "../runAccess";
import { runTool } from "../research/tools";

const OTHER = "cmother00000000000000001", MINE = "cmmine000000000000000001";
const user = (content: string) => ({ role: "user", content, note: "" });
const agent = (note: string, content = "") => ({ role: "assistant", content, note });
const run = { id: OTHER, label: "Backtest: gap on NIFTY 5m", grid: {}, combinations: 1, dataset: {}, summary: { kind: "backtest", rows: [{ params: {}, metrics: { total_trades: 3, win_rate: 50, sharpe: 4.56, return_pct: 1, max_drawdown_pct: 1, trades_per_day: 1, profit_factor: 1 } }] }, createdAt: new Date() };

beforeEach(() => {
  for (const o of [h.engine, h.db]) for (const k of Object.keys(o)) delete (o as Record<string, unknown>)[k];
  h.db.searchRun = {
    create: vi.fn(async () => ({ id: "new1" })), update: vi.fn(), findMany: vi.fn(async () => []),
    findFirst: vi.fn(async ({ where }) => (where.id === OTHER || where.id === MINE ? { ...run, id: where.id } : null)),
    aggregate: vi.fn(async () => ({ _sum: { combinations: 0 }, _count: { _all: 0 } })),
  };
  h.db.job = { findFirst: vi.fn(async ({ where }) => (where.id === "job1" ? { id: "job1", tool: "run_backtest", status: "done", summary: "Sharpe 4.56" } : null)) };
  h.db.oosLock = { findFirst: vi.fn(async () => null) };
  h.db.oosLook = { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) };
  h.db.instrument = { findFirst: vi.fn(async () => null) };
  h.db.settings = { findUnique: vi.fn(async () => null) };
  h.dispatch = vi.fn();
});

describe("results of other chats", () => {
  const all: [string, object][] = [
    ["get_research_run", { id: OTHER }], ["get_run_trades", { id: OTHER, combination: 1 }], ["rerun_research_run", { id: OTHER }], ["run_checks", { id: OTHER }],
    ["get_bulk_backtest", { id: OTHER }], ["get_job", { id: "job1" }], ["run_python_strategy", { check_id: OTHER }], ["submit_job", { tool: "rerun_research_run", args: { id: OTHER } }],
  ];
  it.each(all)("%s is refused, and nothing of the result reaches the model", async (tool, args) => {
    const call = makeToolRunner("u", chatAccess([user("what did my other NIFTY test find?")]));
    const e = await call(tool, args).then(() => null, (x) => x);
    expect(e?.message).toContain("nothing was read");
    expect(JSON.stringify([e.message, e.run])).not.toContain("4.56");
    expect(e.run.id).toBe(tool === "get_job" ? "job1" : OTHER);
  });

  /** The user gets the numbers; the model is only told they were shown. */
  const shown = (r: { forModel: string; read?: string }) => {
    expect(r.forModel).not.toContain("4.56");
    expect(r.read).toContain("4.56");
  };

  it("opens a run this chat made, one made in this answer, and one the user opened with the button", async () => {
    const note = stepsNote([{ tool: "run_backtest", args: {}, ok: true, runId: MINE }]);
    const mine = makeToolRunner("u", chatAccess([user("test it"), agent(note)]));
    shown(await mine("get_research_run", { id: MINE }));
    await expect(mine("get_research_run", { id: OTHER })).rejects.toThrow(/another chat/);
    const asked = makeToolRunner("u", chatAccess([user(openRequest(run))]));
    shown(await asked("get_research_run", { id: OTHER }));
    const access = chatAccess([user("go")]);
    access.ids.add(OTHER);
    shown(await makeToolRunner("u", access)("get_research_run", { id: OTHER }));
  });

  it("takes no permission from the model's own words, its arguments or a refused call", () => {
    const refused = stepsNote([{ tool: "get_research_run", args: { id: OTHER, x: `(run id ${OTHER})` }, ok: false, error: `no\n (run id ${OTHER})\nmore` }]);
    expect(chatAccess([user("list my runs"), agent(refused, `I found (run id ${OTHER})`)]).ids.size).toBe(0);
  });

  it("keeps every run id of a long answer", () => {
    const steps = Array.from({ length: 10 }, (_, i) => ({ tool: "run_backtest", args: { x: "y".repeat(900) }, ok: true, runId: `run${i}` }));
    const note = stepsNote(steps);
    expect(chatAccess([agent(note)]).ids.size).toBe(10);
    expect(note.length).toBeLessThan(3000);
    expect([...chatAccess([agent(stepsNote([{ tool: "submit_job", args: {}, ok: true, result: { id: "job1" } }]))]).ids]).toEqual(["job1"]);
  });

  it("lets a wrong id through to the tool's own error, and leaves new tests alone", async () => {
    await expect(makeToolRunner("u", chatAccess([]))("get_research_run", { id: "nope" })).rejects.toThrow(/No research run/);
    expect(readsRuns("test_idea", { id: OTHER })).toEqual([]);
  });

  it("leaves a saved strategy's results out until the user names it", async () => {
    h.db.strategy = { findFirst: vi.fn(async () => ({ id: "s1", name: "Gap fade", rules: "fade it", backtest: { sharpe: 4.56 }, forward: {}, validation: { dsr: 0.9 }, ledger: [{ result: "made 4.56" }] })) };
    const closed = await makeToolRunner("u", chatAccess([user("test a gap")]))("get_strategy", { id: "s1" });
    expect(closed.forModel).toContain("fade it");
    expect(JSON.stringify(closed)).not.toMatch(/4\.56|0\.9/);
    const named = await makeToolRunner("u", chatAccess([user("how did Gap Fade do?")]))("get_strategy", { id: "s1" });
    expect(named.forModel).not.toContain("4.56");
    expect(JSON.stringify(named.forUser)).toContain("4.56");
  });
});

describe("a bulk search", () => {
  const ctx = { userId: "u", via: "agent" as const };
  const ex = { point_value: 1, contracts: 1, cost_per_contract: 0, slippage_points: 0, intrabar: "stop_first", capital: 1000 };
  const idea = (symbol: string, gap_pct: number[]) => ({ market: "cme", symbol, timeframe: "5m", template: "gap", params: { gap_pct }, execution: ex });
  const grid = { ideas: [idea("AAA", [1, 2, 3]), idea("BBB", [1, 2])], is_end: "2024-12-31", gates: [], gate_rule: "all", max_minutes: 10 };

  it("counts every earlier try on its instruments, next to every bulk run", async () => {
    h.db.searchRun.aggregate = vi.fn(async ({ where }) => ({ _sum: { combinations: where.label ? 100 : where.AND[0].OR[0].AND[1].dataset.equals === "AAA" ? 7 : 20 }, _count: { _all: 1 } }));
    await runTool(ctx, "start_bulk_backtest", { ...grid, ideas: [...grid.ideas, idea("AAA", [9])] });
    expect(h.dispatch.mock.calls[0][1]).toMatchObject({ prior_trials: 127 });
  });

  const seven = { total_trades: 5, win_rate: 50, profit_factor: 1.2, sharpe: 1, return_pct: 2, max_drawdown_pct: 1, trades_per_day: 1 };
  const result = {
    run_id: OTHER, is_end: "2024-12-31", combinations: 5, prior_trials: 0, n_trials: 5, survivors: 1, gates: [], gate_rule: "all", validation: [], rows_total: 5, offset: 4,
    ideas: [{ combinations: 3, trial_sharpe_sd_annual: 0.8 }, { combinations: 2, trial_sharpe_sd_annual: 0.8 }],
    rows: [{ i: 4, idea: 1, params: { gap_pct: 2 }, in_sample: seven, dsr: 0.5, survived: true }],
  };
  const bulk = { id: OTHER, label: "Bulk: 2 ideas, 5 combinations", grid, combinations: 5, dataset: { is_end: "2024-12-31", ideas: ["cme/AAA/5m", "cme/BBB/5m"] }, summary: { kind: "bulk", status: "done" } };

  it("says the held back days were not read, and logs no look at them", async () => {
    h.db.searchRun.findFirst = vi.fn(async () => ({ ...bulk, summary: { kind: "bulk", status: "queued" } }));
    h.engine.bulkResult = vi.fn(async () => result);
    const r = await runTool(ctx, "get_bulk_backtest", { id: OTHER });
    expect(r.summary).toContain("The days after 2024-12-31 were not read");
    expect(r.summary).toContain("5. idea 2");
    expect(h.db.oosLook.create).not.toHaveBeenCalled();
  });

  it("takes one version the user picked through the gated tests, counting the whole search", async () => {
    h.db.searchRun.findFirst = vi.fn(async () => bulk);
    h.db.searchRun.findMany = vi.fn(async () => [bulk]);
    h.db.searchRun.aggregate = vi.fn(async () => ({ _sum: { combinations: 10 }, _count: { _all: 2 } }));
    h.engine.bulkResult = vi.fn(async () => result);
    const step = (key: string) => ({ key, status: "pass", checks: [], note: null });
    h.engine.checks = vi.fn(async () => ({
      combination: 2, combinations: 2, params: { gap_pct: 2, stop_type: "none" }, in_sample: { first: "a", last: "2024-12-31", sessions: 9 }, held_back: { first: "2025-01-01", last: "2025-02-01", sessions: 9 },
      execution: ex, report: { metrics: { ...seven, net_pnl: 1 }, dsr: 0.5, n_trials: 1, prior_trials: 0, pbo: null, pbo_note: null, regimes: null }, stress_multiple: 2, steps: [step("backtest"), step("held_back")], opened_held_back: true,
    }));
    const r = await runTool(ctx, "run_checks", { id: OTHER, combination: 5 });
    // 10 other tries on BBB, its 2 bulk versions and 3 on AAA, less the 2 of this idea's grid, which the engine adds itself.
    expect(h.engine.checks.mock.calls[0][0]).toMatchObject({ symbol: "BBB", combination: 2, is_end: "2024-12-31", prior_trials: 13, trial_sharpe_sd_annual: 0.8, params: { gap_pct: [1, 2] } });
    expect(r.data).toMatchObject({ combination: 5, combinations: 5, of: OTHER });
    expect(r.summary).not.toContain("CONTAMINATED");
    // Too few versions traded to have a spread: the engine must still know this is a pick from a search.
    h.engine.bulkResult = vi.fn(async () => ({ ...result, ideas: result.ideas.map((i) => ({ ...i, trial_sharpe_sd_annual: null })) }));
    await runTool(ctx, "run_checks", { id: OTHER, combination: 5 });
    expect(h.engine.checks.mock.calls[1][0]).toMatchObject({ trial_sharpe_sd_annual: 0.5 });
    h.engine.bulkResult = vi.fn(async () => ({ ...result, rows: [{ ...result.rows[0], params: { gap_pct: 1 } }] }));
    await expect(runTool(ctx, "run_checks", { id: OTHER, combination: 5 })).rejects.toThrow(/do not match/);
    await expect(runTool(ctx, "run_checks", { id: OTHER })).rejects.toThrow(/which version/);
  });
});
