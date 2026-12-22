import { describe, expect, it } from "vitest";
import { fitSteps, pickPage } from "../chatView";

describe("saved chats stay small enough to send", () => {
  it("leaves out the largest result first and keeps its run id", () => {
    const steps = [{ tool: "test_idea", args: { symbol: "NIFTY" }, ok: true, runId: "r1", result: "x".repeat(900) }, { tool: "series_stats", args: {}, ok: true, result: "y".repeat(100) }];
    expect(fitSteps(steps, 5000)).toEqual(steps);
    expect(fitSteps(steps, 500)).toEqual([{ tool: "test_idea", args: { symbol: "NIFTY" }, ok: true, runId: "r1", cut: true }, steps[1]]);
    expect(fitSteps(steps, 10)).toHaveLength(2);
  });
  it("gives the newest messages that fit, oldest first, and always one", () => {
    expect(pickPage(["d", "c", "b", "a"], 3)).toEqual({ page: ["b", "c", "d"], more: true });
    expect(pickPage(["b", "a"], 3)).toEqual({ page: ["a", "b"], more: false });
    expect(pickPage(["x".repeat(50), "a"], 3, 10)).toEqual({ page: ["x".repeat(50)], more: true });
  });
});
