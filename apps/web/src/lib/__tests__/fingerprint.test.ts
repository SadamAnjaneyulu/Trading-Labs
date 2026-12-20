import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("../../components/AgentChat", () => ({ useAgentChat: () => ({}) }));
import { diffPaths, makeFingerprint, resultHash, sha256Hex, stableStringify } from "../research/fingerprint";
import { compareCut, lookaheadPassed, pickCuts, type TradePair } from "../research/lookahead";
import { summariseCodeCheck, summariseRerun } from "../research/format";
import { TOOL_SPECS, toolJsonSchema, RESEARCH_RULES } from "../research/specs";
import { AGENT_TOOLS } from "../ai";

describe("fingerprints", () => {
  it("writes the same JSON for the same value whatever the key order", () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe('{"a":[1,{"d":2}],"b":1}');
    expect(stableStringify({ x: 1, y: 2 })).toBe(stableStringify({ y: 2, x: 1 }));
  });

  it("hashes a result without its own fingerprint", () => {
    expect(resultHash({ rows: [1], fingerprint: { engine: "a" } })).toBe(resultHash({ rows: [1] }));
    expect(resultHash({ rows: [1] })).not.toBe(resultHash({ rows: [2] }));
  });

  it("records code, request and result hashes", () => {
    const f = makeFingerprint({ engine: { engine: "abc", data: { sha256: "d", rows: 3, first: "x", last: "y" } }, code: "def strategy(bars, ex): pass", request: { a: 1 }, result: { r: 1 } });
    expect(f.engine_commit).toBe("abc");
    expect(f.data?.rows).toBe(3);
    expect(f.code_sha256).toBe(sha256Hex("def strategy(bars, ex): pass"));
    expect(f.request_sha256).toBe(sha256Hex('{"a":1}'));
    expect(makeFingerprint({ request: {}, result: {} }).code_sha256).toBeNull();
  });

  it("lists the paths that moved, never the values", () => {
    const d = diffPaths({ rows: [{ a: 1, b: 2 }] }, { rows: [{ a: 1, b: 3 }, { a: 1 }] });
    expect(d).toEqual({ count: 2, paths: ["rows.length", "rows[0].b"] });
    expect(diffPaths({ a: 1 }, { a: 1 + 1e-12 }).count).toBe(0);
    expect(diffPaths({ a: 1 }, { a: 1, extra: 2 }, { commonKeysOnly: true }).count).toBe(0);
    expect(diffPaths({ a: 1 }, { a: 1, extra: 2 }).paths).toEqual(["extra"]);
  });
});

describe("look ahead truncation test", () => {
  const days = Array.from({ length: 12 }, (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`);
  const full: TradePair[] = [["2025-01-02T15:00:00Z", 10], ["2025-01-05T15:00:00Z", -5], ["2025-01-09T15:00:00Z", 3]];

  it("spreads the cuts evenly and needs enough sessions", () => {
    expect(pickCuts([...days, ...days], 2)).toEqual(["2025-01-05", "2025-01-09"]);
    expect(pickCuts(days.slice(0, 3), 2)).toEqual([]);
  });

  it("passes code whose trades before the cut are identical, ignoring the end of data close", () => {
    const c = compareCut(full, { cut: "2025-01-07", last_ts: "2025-01-06T21:00:00+00:00", trades: [["2025-01-02T15:00:00+00:00", 10], ["2025-01-05T15:00:00Z", -5], ["2025-01-06T21:00:00Z", 1]] });
    expect([c.compared_full, c.only_in_full, c.only_in_cut]).toEqual([2, 0, 0]);
    expect(lookaheadPassed([c])).toBe(true);
  });

  it("fails code whose earlier trades change when later bars are removed", () => {
    const c = compareCut(full, { cut: "2025-01-07", last_ts: "2025-01-06T21:00:00Z", trades: [["2025-01-02T15:00:00Z", 11]] });
    expect(c.only_in_full).toBe(2);
    expect(c.only_in_cut).toBe(1);
    expect(c.examples[0]).toContain("2025-01-02T15:00:00Z");
    expect(c.examples.join(" ")).not.toContain("11");
    expect(lookaheadPassed([c])).toBe(false);
  });

  it("fails when a cut run crashed or there were no cuts", () => {
    expect(lookaheadPassed([compareCut(full, { cut: "x", last_ts: null, trades: [], error: "boom" })])).toBe(false);
    expect(lookaheadPassed([])).toBe(false);
  });
});

describe("summaries of checks and reruns", () => {
  it("says a failed check blocks the run and names each finding", () => {
    const s = summariseCodeCheck({
      passed: false, smoke: null, lookahead: [], run_error: null,
      static: { ok: false, errors: [{ line: 1, message: "Import of os is not allowed." }], warnings: [{ line: 4, message: "shift() with a negative number" }], params: null },
    });
    expect(s).toContain("Check FAILED");
    expect(s).toContain("Error, line 1: Import of os");
    expect(s).toContain("Warning, line 4");
  });

  it("reports a passed check with its cuts", () => {
    const s = summariseCodeCheck({
      passed: true, run_error: null, smoke: { bars: 1000, trades: 40 },
      static: { ok: true, errors: [], warnings: [], params: { window: 20 } },
      lookahead: [{ cut: "2025-03-01", last_ts: "2025-02-28T21:00:00Z", compared_full: 12, compared_cut: 12, only_in_full: 0, only_in_cut: 0, examples: [] }],
    }, "run1");
    expect(s).toContain("Check PASSED");
    expect(s).toContain('Declared PARAMS: {"window":20}');
    expect(s).toContain("the 12 trades before the cut are identical");
  });

  it("says what changed in a rerun without numbers", () => {
    const s = summariseRerun({
      of: "r1", label: "Validation: gap on MNQ 5m",
      same: { data: false, engine: true, web: true, code: true, result: false },
      old: { data: "aaaaaaaaaaaaaaaa", engine: "e1", web: "w1" }, now: { data: "bbbbbbbbbbbbbbbb", engine: "e1", web: "w1" },
      diff: { count: 3, paths: ["[0].out_of_sample.sharpe"] },
    });
    expect(s).toContain("DIFFERS");
    expect(s).toContain("Data: changed, aaaaaaaaaaaa then, bbbbbbbbbbbb now");
    expect(s).toContain("[0].out_of_sample.sharpe");
  });
});

describe("check tool wiring", () => {
  it("requires the code, the series and the execution settings", () => {
    const j = toolJsonSchema("check_strategy_code") as { required: string[] };
    expect(j.required).toEqual(expect.arrayContaining(["market", "symbol", "timeframe", "code", "execution"]));
    expect(TOOL_SPECS.rerun_research_run.input.safeParse({}).success).toBe(false);
  });

  it("gives the in app agent the check, and the rules require it", () => {
    expect(AGENT_TOOLS).toContain("check_strategy_code");
    expect(RESEARCH_RULES).toContain("check_strategy_code");
  });
});

describe("code parameter grids", () => {
  it("expands every combination in grid order", async () => {
    const { expandCodeGrid } = await import("../research/grid");
    expect(expandCodeGrid({ window: [10, 20], k: 1.5 }, ["window", "k"])).toEqual([{ window: 10, k: 1.5 }, { window: 20, k: 1.5 }]);
  });

  it("needs exactly the declared PARAMS and caps the size", async () => {
    const { expandCodeGrid } = await import("../research/grid");
    expect(() => expandCodeGrid({ window: 10 }, ["window", "k"])).toThrow(/missing k/);
    expect(() => expandCodeGrid({ window: 10, x: 1 }, ["window"])).toThrow(/does not declare/);
    expect(() => expandCodeGrid({ a: Array.from({ length: 15 }, (_, i) => i), b: Array.from({ length: 15 }, (_, i) => i) }, ["a", "b"])).toThrow(/limit/);
  });

  it("documents grids on run_python_strategy", () => {
    expect(TOOL_SPECS.run_python_strategy.description).toContain("PARAMS");
    expect(TOOL_SPECS.run_python_strategy.input.safeParse({}).success).toBe(false);
  });
});

describe("backtest these rules", () => {
  it("sends only the strategy's own words and asks for what is missing", async () => {
    const { rulesPrompt } = await import("../../components/BacktestRulesButton");
    const p = rulesPrompt({ name: "Gap fade", market: "US futures", instrument: "MNQ", timeframe: "5m", hypothesis: "", rules: "Fade gaps over 0.3%." });
    expect(p).toContain('"Gap fade"');
    expect(p).toContain("Instrument: MNQ (US futures).");
    expect(p).toContain("Rules:\nFade gaps over 0.3%.");
    expect(p).toContain("ask me only for what is still missing");
    expect(p).not.toContain("Hypothesis");
  });
});

describe("published base costs", () => {
  it("covers the five desk instruments with sources and labels slippage as an assumption", async () => {
    const { BASE_COSTS, baseCostFor } = await import("../baseCosts");
    for (const k of ["MNQ", "MES", "MGC", "NIFTYFUT", "SENSEXFUT"]) {
      const b = BASE_COSTS[k];
      expect(b.pointValue).toBeGreaterThan(0);
      expect(b.costPerContract).toBeGreaterThan(0);
      expect(b.source).toContain("assumption");
    }
    expect(baseCostFor("nifty")?.pointValue).toBe(65);
    expect(baseCostFor("MNQ")?.costPerContract).toBeCloseTo(2 * (0.35 + 0.01 + 0.19 + 0.39));
    expect(baseCostFor("ES")).toBeNull();
  });
});

describe("out of sample lock", () => {
  it("keeps discovery before the lock and the in sample of a validation before it", async () => {
    const { checkLock } = await import("../research/oosLock");
    const s = "cme/MNQ/5m";
    expect(checkLock(null, {}, s).ok).toBe(true);
    expect(checkLock("2025-01-01", { end: "2024-12-31" }, s).ok).toBe(true);
    const open = checkLock("2025-01-01", {}, s);
    expect(open.ok).toBe(false);
    if (!open.ok) expect(open.message).toContain("on or before 2024-12-31");
    expect(checkLock("2025-01-01", { end: "2025-01-01T00:00:00Z" }, s).ok).toBe(false);
    expect(checkLock("2025-01-01", { end: "2024-12-31T23:59:00-01:00" }, s).ok).toBe(false);
    expect(checkLock("2025-01-01", { end: "2024-12-31T23:30:00Z" }, s).ok).toBe(false);
    expect(checkLock("2025-01-01", { end: "2024-12-31T05:30:00+05:30" }, s).ok).toBe(true);
    expect(checkLock("2025-01-01", { end: "not a date" }, s).ok).toBe(false);
    expect(checkLock("2025-01-01", { is_end: "2024-12-31" }, s).ok).toBe(true);
    expect(checkLock("2025-01-01", { is_end: "2025-01-01" }, s).ok).toBe(false);
  });

  it("is a tool only the user's date sets, and validation can count prior trials", () => {
    expect(TOOL_SPECS.set_oos_lock.description).toContain("never call this unless the user gave the date");
    expect(TOOL_SPECS.validate_strategy.input.safeParse({}).success).toBe(false);
    expect(Object.keys((toolJsonSchema("validate_strategy") as { properties: object }).properties)).toContain("count_prior_trials");
  });
});

describe("job queue tools", () => {
  it("queues only heavy tools and needs a job id to read or cancel", () => {
    const ok = TOOL_SPECS.submit_job.input.safeParse({ tool: "validate_strategy", args: { market: "cme" } });
    expect(ok.success).toBe(true);
    expect(TOOL_SPECS.submit_job.input.safeParse({ tool: "submit_job", args: {} }).success).toBe(false);
    expect(TOOL_SPECS.submit_job.input.safeParse({ tool: "list_market_data", args: {} }).success).toBe(false);
    expect(TOOL_SPECS.get_job.input.safeParse({}).success).toBe(false);
    expect(TOOL_SPECS.cancel_job.readOnly).toBe(false);
  });
});
