import { describe, expect, it } from "vitest";
import { withExchangeFee } from "../baseCosts";
import { checkText, checksVerdict, sawAfter } from "../checks";
import type { CheckStep } from "../engine";

const steps = (...s: CheckStep["status"][]): CheckStep[] =>
  (["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"] as const).map((key, i) => ({ key, status: s[i] ?? "not_run", checks: [], note: null }));

describe("what the gated tests say", () => {
  it("names the step it stopped at and never calls a pass proof", () => {
    expect(checksVerdict({ steps: steps("pass", "pass", "fail") })).toEqual({ bad: true, text: "Stopped at step 3, Overfitting. Later tests did not run." });
    expect(checksVerdict({ steps: steps("pass", "pass", "not_measured", "pass", "pass") }).text).toContain("Overfitting could not be measured");
    expect(checksVerdict({ steps: steps("pass", "pass", "pass", "pass", "pass", "contaminated") }).text).toContain("seen before");
    expect(checksVerdict({ steps: steps("pass", "pass", "pass", "pass", "pass", "pass") }).text).toContain("not proof");
  });

  it("writes each limit beside its value", () => {
    expect(checkText({ name: "dsr", value: 0.4, op: ">=", limit: 0.95, status: "fail" })).toBe("Deflated Sharpe: 0.40 (needs at least 0.95)");
    expect(checkText({ name: "profit_factor", value: null, infinite: true, op: ">", limit: 1, status: "pass" })).toBe("Profit factor: no losing trade (needs above 1)");
  });

  it("counts earlier runs that already showed the held back days", () => {
    const run = (kind: string, to: string | null, extra = {}) => ({ summary: { kind, ...extra }, dataset: { to } });
    const earlier = [run("backtest", "2025-12-31"), run("backtest", "2025-06-30"), run("code", null), run("validation", "2025-12-31"), run("series_stats", null)];
    expect(sawAfter(earlier, "2025-06-30")).toBe(2);
  });
});

describe("the published exchange fee", () => {
  const req = (market: string, execution: Record<string, unknown> = {}) => ({ market, execution });
  it("is added to a crypto request that gives none, and only then", () => {
    expect(withExchangeFee(req("binance")).args.execution).toEqual({ fee_pct: 0.1 });
    expect(withExchangeFee(req("binance-perp")).args.execution).toEqual({ fee_pct: 0.05 });
    expect(withExchangeFee(req("binance", { fee_pct: 0 }))).toEqual({ args: req("binance", { fee_pct: 0 }), added: false });
    expect(withExchangeFee(req("nse")).added).toBe(false);
  });
  it("reaches every idea of a bulk request", () => {
    const r = withExchangeFee({ ideas: [req("nse"), req("binance")] });
    expect(r.added).toBe(true);
    expect(r.args.ideas.map((i) => i.execution)).toEqual([{}, { fee_pct: 0.1 }]);
  });
});
