import { describe, expect, it } from "vitest";
import { changePrompt, changes, editPlan, editRequest, formOf, parseValues, ruleLine, sameVersions } from "@/lib/runEdit";

const params = { fast: 5, slow: 20, direction: "both", stop_type: "none", stop_value: 0, target_type: "none", target_value: 0, intraday: true };
const request = { market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 15, hours: "09:15-15:30 Asia/Kolkata", start: "2020-01-01T03:45:00+00:00", end: "2026-01-01T03:45:00+00:00", is_end: "2024-11-29",
  template: "ma_cross", params, execution: { point_value: 65, slippage_points: 2, cost_per_contract: 990, fee_pct: 0 } };
const idea = { dataset: { request, sources: { point_value: "published base cost", slippage_points: "given in the request" } }, summary: { kind: "checks", is_idea: true, params } };
const search = {
  dataset: { request: { ...request, is_end: undefined, end: "2024-12-02T03:45:00+00:00", params: { ...params, fast: [5, 10] } }, held_end: null },
  summary: { kind: "backtest", rows: [{ params }, { params: { ...params, fast: 10 } }] },
};

describe("values typed in a box", () => {
  it("reads one value, a list and a range", () => {
    expect(parseValues("3", 1)).toEqual({ values: [3] });
    expect(parseValues("3, 5,8", 1)).toEqual({ values: [3, 5, 8] });
    expect(parseValues("0.1 to 0.5 step 0.1", 1)).toEqual({ values: [0.1, 0.2, 0.3, 0.4, 0.5] });
    expect(parseValues("5 to 20 step 5, 50", 1)).toEqual({ values: [5, 10, 15, 20, 50] });
    expect(parseValues("yes, no", true)).toEqual({ values: [true, false] });
  });
  it("says what is wrong and guesses nothing", () => {
    for (const [t, why] of [["", /at least one/], ["5 to 50", /step/], ["x", /not a number/], ["50 to 5 step 5", /low to high/], ["1 to 9999 step 1", /The most is 500/], ["3, 3", /twice/]] as const)
      expect((parseValues(t, 1) as { error: string }).error).toMatch(why);
  });
});

describe("versions that are the same trades", () => {
  it("counts sizes that belong to no stop or no target", () => {
    expect(sameVersions({ ...params, fast: [5, 10] })).toBe(0);
    expect(sameVersions({ ...params, stop_type: ["none", "points"], stop_value: [10, 20, 30] })).toBe(2);
    expect(sameVersions({ ...params, fast: [5, 10], stop_type: ["none", "points"], stop_value: [10, 20, 30] })).toBe(4);
    expect(sameVersions({ n: [1, 2] })).toBe(0);
  });
});

describe("editing a stored run", () => {
  it("sends an untouched form back exactly as the first run had it", () => {
    const p = editPlan(idea)!;
    expect(editRequest(p, formOf(p), true)).toEqual({ args: {
      market: "nse", symbol: "NIFTY", timeframe: "15m", hours: request.hours, start: request.start, end: request.end, template: "ma_cross", params, execution: { slippage_points: 2 },
    } });
  });
  it("keeps a split the run was given only while the instrument has none", () => {
    const p = editPlan(idea)!;
    expect(editRequest(p, formOf(p), false)).toMatchObject({ args: { is_end: "2024-11-29" } });
  });
  it("lets another instrument bring its own costs and hours", () => {
    const p = editPlan(idea)!;
    const r = editRequest(p, { ...formOf(p), symbol: "BANKNIFTY" }, true) as { args: Record<string, unknown> };
    expect(r.args).toMatchObject({ symbol: "BANKNIFTY", execution: {} });
    expect(r.args).not.toHaveProperty("hours");
    expect(editRequest(p, { ...formOf(p), slippage_points: "3" }, true)).toMatchObject({ args: { execution: { slippage_points: 3 } } });
    expect(editRequest(p, { ...formOf(p), slippage_points: "-1" }, true)).toHaveProperty("error");
    expect(editRequest(p, { ...formOf(p), timeframe: "soon" }, true)).toHaveProperty("error");
    expect(editRequest(p, { ...formOf(p), params: { ...params, fast: [10, 40] } }, true)).toMatchObject({ error: expect.stringMatching(/Fast average, bars" must be below/) });
  });
  it("starts from a search, or from one version of it, without its end", () => {
    expect(editPlan(search)!.params.fast).toEqual([5, 10]);
    expect(editPlan(search, 2)!.params.fast).toBe(10);
    expect(editPlan(search)!.end).toBeUndefined();
    expect(editPlan(search, undefined, false)!.end).toBe("2024-12-02T03:45:00+00:00");
    expect(editPlan(search, 3)).toBeNull();
    expect(editPlan({ dataset: { request }, summary: { kind: "time_profile" } })).toBeNull();
  });
  it("names what changed", () => {
    const a = editPlan(idea)!;
    expect(changes(a, a)).toEqual([]);
    expect(changes(a, { ...a, params: { ...params, fast: [3, 5, 8] }, timeframe: "5m" })).toEqual(["Bars: 15m to 5m", "Fast average, bars: 5 to 3, 5, 8"]);
  });
  it("writes the rules in one line", () => {
    const a = editPlan(idea)!;
    expect(ruleLine(a)).toBe("fast 5, slow 20, both ways, no stop, no target, same day");
    expect(ruleLine({ ...a, params: { ...params, fast: [1, 2, 3, 4, 5], stop_type: ["none", "pct"], stop_value: [1, 2] } })).toBe("fast 1 to 5 (5 values), slow 20, both ways, no stop or stop 1/2%, no target, same day");
    expect(ruleLine({ ...a, template: undefined, code: "x", params: { n: [3, 5] } })).toBe("n 3/5");
  });
  it("gives the agent the rules and the change, and no result", () => {
    const t = changePrompt("Idea", "run9", editPlan(idea), " only after 10:00 ");
    expect(t).toContain("fast=5");
    expect(t).toMatch(/^Change my strategy: only after 10:00\n/);
    expect(t).not.toContain("run9");
    expect(changePrompt("BTC study", "run9", null, "10 minute slots")).toContain("run9");
  });
});
