import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

type Fake = Mock<(...a: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = vi.hoisted(() => ({ engine: {} as Record<string, Fake>, db: {} as Record<string, Record<string, Fake>> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));
vi.mock("@/lib/codeRunner", () => ({}));
vi.mock("@/lib/bulk", () => ({}));
vi.mock("../research/jobs", () => ({ scheduleDrain: vi.fn() }));

import { ideaLines, type IdeaInfo } from "../checks";
import { DEFAULT_GATES } from "../constants";
import { runTool, type ToolContext } from "../research/tools";
import { evidenceFromRun, importedEvidence } from "../runEvidence";

const LOCK = "2024-01-01";
const series = { market: "nse", symbol: "NIFTY", timeframe: "5m" };
const execution = { point_value: 65, contracts: 1, cost_per_contract: 1, slippage_points: 1, intrabar: "stop_first", capital: 100000 };
const validation = { ...series, template: "gap", params: {}, execution, is_end: "2023-06-30" };
const ctx = (via: ToolContext["via"]) => ({ userId: "u", via });
const metrics = { total_trades: 10, win_rate: 50, profit_factor: 1, sharpe: 1, return_pct: 1, max_drawdown_pct: 1, trades_per_day: 1 };
const validated = {
  template: "gap", combinations: 1, rows: [{ params: {}, in_sample: metrics, out_of_sample: metrics, dsr: 0.5 }], execution, bars: 100,
  in_sample: { first: "2022-01-03", last: "2023-06-30", sessions: 300 }, out_of_sample: { first: "2023-07-03", last: "2025-01-01", sessions: 300 },
  deflated_sharpe: { n_trials: 1 }, pbo: { skipped: "one version" }, walk_forward: null, ambiguous_bars: 0, fingerprint: undefined,
};

let locked = true;
beforeEach(() => {
  locked = true;
  for (const o of [h.engine, h.db]) for (const k of Object.keys(o)) delete (o as Record<string, unknown>)[k];
  h.engine.validate = vi.fn(async () => validated);
  h.db.searchRun = {
    create: vi.fn(async () => ({ id: "new1" })), findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null),
    aggregate: vi.fn(async () => ({ _sum: { combinations: 0 }, _count: { _all: 0 } })),
  };
  h.db.oosLock = {
    findFirst: vi.fn(async () => (locked ? { oosStart: new Date(`${LOCK}T00:00:00Z`) } : null)),
    findUnique: vi.fn(async () => ({ id: "l1", oosStart: new Date(`${LOCK}T00:00:00Z`), history: [] })), update: vi.fn(), create: vi.fn(),
  };
  h.db.oosLook = { count: vi.fn(async () => 0), create: vi.fn(async () => ({})) };
  h.db.instrument = { findFirst: vi.fn(async () => null) };
  h.db.settings = { findUnique: vi.fn(async () => null), upsert: vi.fn() };
});

describe("held back days open only through the gated tests", () => {
  it.each(["agent", "api", "mcp"] as const)("a validation across the lock is refused for %s, before anything is read", async (via) => {
    await expect(runTool(ctx(via), "validate_strategy", validation)).rejects.toThrow(/held back/);
    await expect(runTool(ctx(via), "validate_strategy", { ...validation, end: "2025-01-01" })).rejects.toThrow(/held back/);
    expect(h.engine.validate).not.toHaveBeenCalled();
  });

  it("still splits the open days, and leaves the user's own pages as they were", async () => {
    await runTool(ctx("api"), "validate_strategy", { ...validation, end: "2023-12-31" });
    await runTool(ctx("app"), "validate_strategy", validation);
    expect(h.engine.validate).toHaveBeenCalledTimes(2);
  });

  it("changes nothing for an instrument with no lock", async () => {
    locked = false;
    await runTool(ctx("mcp"), "validate_strategy", validation);
    expect(h.engine.validate).toHaveBeenCalledOnce();
  });

  it("lets only the user move a lock later", async () => {
    const move = (via: ToolContext["via"], oos_start: string) => runTool(ctx(via), "set_oos_lock", { ...series, oos_start, reason: "I want to look again" });
    for (const via of ["agent", "api", "mcp"] as const) await expect(move(via, "2030-01-01")).rejects.toThrow(/only the user/);
    expect(h.db.oosLock.update).not.toHaveBeenCalled();
    await move("api", "2023-01-01");
    await move("app", "2030-01-01");
    expect(h.db.oosLock.update).toHaveBeenCalledTimes(2);
  });

  it("lets only the user loosen or turn off a gate", async () => {
    for (const change of [{ pbo: 0.9 }, { pbo: null }, { dsr: 0.1 }, { pbo: 0.1, wfe: 0 }])
      await expect(runTool(ctx("agent"), "set_gates", change)).rejects.toThrow(/loosen/);
    expect(h.db.settings.upsert).not.toHaveBeenCalled();
    await runTool(ctx("agent"), "set_gates", { pbo: DEFAULT_GATES.pbo! / 2, dsr: 0.99 });
    await runTool(ctx("app"), "set_gates", { pbo: null });
    expect(h.db.settings.upsert).toHaveBeenCalledTimes(2);
  });

  it("counts an earlier backtest that already covered the out of sample days", async () => {
    locked = false;
    h.db.searchRun.findMany = vi.fn(async ({ where }) => (where.OR ? [{ dataset: { market: "nse", symbol: "NIFTY", to: "2025-01-01" }, summary: { kind: "backtest" }, grid: {} }] : []));
    const r = await runTool(ctx("api"), "validate_strategy", validation);
    expect(r.data).toMatchObject({ oos_looks_before: 1 });
    expect(r.summary).toContain("CONTAMINATED");
  });
});

describe("every run is recorded", () => {
  it("strips the character Postgres refuses, so it cannot lose the record", async () => {
    await runTool(ctx("app"), "validate_strategy", { ...validation, params: { entry: "cross up\u0000" } });
    expect(JSON.stringify(h.db.searchRun.create.mock.calls[0][0])).not.toContain("\\u0000");
  });

  it("shows no result when the record cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.db.searchRun.create = vi.fn(async () => { throw new Error("database is down"); });
    await expect(runTool(ctx("app"), "validate_strategy", validation)).rejects.toThrow(/could not be recorded/);
  });
});

describe("evidence belongs to the trades it was measured on", () => {
  it("drops every number and pass mark on a new import, and keeps what only holds a strategy back", () => {
    const old = { dsr: 0.99, pbo: 0.01, wfe: 0.9, null: 99, top5: 10, trials: 5, cost: "pass" as const, cross: "pass" as const, oos: "untouched" as const, from: { pbo: "run1", forward: "import" } };
    expect(importedEvidence(old, { dsr: 0.2, trials: 7 })).toEqual({
      dsr: 0.2, top5: null, trials: 7, pbo: null, wfe: null, null: null, cost: "", cross: "", oos: "", from: { backtest: "import", forward: "import", dsr: "import", trials: "import" },
    });
    expect(importedEvidence({ cost: "fail", cross: "fail", oos: "contaminated" }, {})).toMatchObject({ cost: "fail", cross: "fail", oos: "contaminated" });
  });

  it("keeps the seen mark of held back days that failed", () => {
    const run = { id: "r", summary: { kind: "checks", idea: {}, seen_before: 2, report: { metrics, dsr: 0.5, pbo: null, n_trials: 3 }, steps: [{ key: "held_back", status: "fail", checks: [] }] } };
    expect(evidenceFromRun(run)).toMatchObject({ validation: { oos: "contaminated" } });
  });
});

describe("what an idea card says about its split and costs", () => {
  const w = { first: "2022-01-03", last: "2023-06-30", sessions: 300 };
  const idea: IdeaInfo = {
    rule: { name: "gap", params: {}, filled: [] }, instrument: "nse/NIFTY", bars: "5m", hours: null, new_split: false, tries: 2, warnings: [],
    window: { available: w, in_sample: w, held_back: w } as IdeaInfo["window"], settings: [{ name: "cost_per_contract", value: 40, from: "saved" }],
  };

  it("names a split of its own, and says when no commission was charged", () => {
    expect(ideaLines(idea).join("\n")).toContain("The same split as every idea");
    expect(ideaLines(idea).join("\n")).not.toContain("before commissions");
    const other = ideaLines({ ...idea, own_split: LOCK, settings: [{ name: "cost_per_contract", value: 0, from: "no published cost, so before costs" }] }).join("\n");
    expect(other).toContain(`held back from ${LOCK}`);
    expect(other).not.toContain("The same split");
    expect(other).toContain("before commissions");
  });
});
