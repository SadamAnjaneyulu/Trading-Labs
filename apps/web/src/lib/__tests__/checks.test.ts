import { describe, expect, it } from "vitest";
import { withExchangeFee } from "../baseCosts";
import { carryOn, checkText, checksVerdict, examReady, sawAfter } from "../checks";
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

  it("keeps a failed step failed after the user goes past it", () => {
    expect(checksVerdict({ steps: steps("fail", "pass", "fail") }).text).toBe("Failed steps 1 (Backtest) and 3 (Overfitting). Later tests did not run.");
    const all = checksVerdict({ steps: steps("fail", "pass", "pass", "pass", "pass", "pass") });
    expect(all).toEqual({ bad: true, text: "Failed step 1, Backtest. You chose to run the later tests anyway." });
  });

  it("offers the next step, and never the final exam", () => {
    expect(carryOn({ steps: steps("fail") })).toEqual({ next: "lookahead", goPast: ["backtest"] });
    expect(carryOn({ steps: steps("fail", "pass", "fail"), go_past: ["backtest"] })).toEqual({ next: "walk_forward", goPast: ["backtest", "overfitting"] });
    expect(carryOn({ steps: steps("fail", "pass", "pass", "pass", "pass"), go_past: ["backtest"] })).toBeNull();
    expect(carryOn({ steps: steps("pass", "pass", "pass", "pass", "pass", "pass") })).toBeNull();
  });

  it("says when only the final exam is left", () => {
    expect(checksVerdict({ steps: steps("pass", "pass", "pass", "pass", "pass") })).toEqual({ bad: false, text: "Passed steps 1 to 5. The final exam has not been taken." });
    expect(checksVerdict({ steps: steps("fail", "pass", "pass", "pass", "pass") }).bad).toBe(true);
    expect(examReady({ steps: steps("fail", "pass", "pass", "pass", "pass") })).toBe(true);
    expect(examReady({ steps: steps("pass", "pass", "fail") })).toBe(false);
  });

  it("writes each limit beside its value", () => {
    expect(checkText({ name: "dsr", value: 0.4, op: ">=", limit: 0.95, status: "fail" })).toBe("Deflated Sharpe: 0.40 (needs at least 0.95)");
    expect(checkText({ name: "profit_factor", value: null, infinite: true, op: ">", limit: 1, status: "pass" })).toBe("Profit factor: no losing trade (needs above 1)");
  });

  it("counts earlier runs that already showed the held back days", () => {
    const run = (kind: string, to: string | null, extra = {}) => ({ summary: { kind, ...extra }, dataset: { to } });
    const earlier = [run("backtest", "2025-12-31"), run("backtest", "2025-06-30"), run("code", null), run("validation", "2025-12-31"), run("series_stats", null)];
    expect(sawAfter(earlier, "2025-06-30", "nse/NIFTY", "2025-12-31")).toBe(3);
  });

  it("counts studies of returns, and no run whose days do not overlap the held back ones", () => {
    const run = (kind: string, start: string | null, end: string | null) => ({ summary: { kind }, dataset: { start, end } });
    const earlier = [
      run("series_stats", "2025-01-01", "2025-08-31"), run("order_book", null, "2025-08-31"), run("series_stats", null, "2025-06-30"),
      run("backtest", "2026-01-01", null), run("backtest", "2025-12-31", null), run("code_check", null, null),
    ];
    expect(sawAfter(earlier, "2025-06-30", "nse/NIFTY", "2025-12-31")).toBe(3);
  });

  it("counts earlier gated tests with a later cutoff, and time profiles of every session", () => {
    const run = (kind: string, is_end: string | null, to: string | null = null) => ({ summary: { kind }, dataset: { is_end, to } });
    const earlier = [run("checks", "2025-09-30"), run("checks", "2025-06-30"), run("time_profile", null), run("time_profile", "2025-09-30")];
    expect(sawAfter(earlier, "2025-06-30", "nse/NIFTY", "2025-12-31")).toBe(2);
  });

  it("counts days an earlier validation was built on, unless the out of sample log already has it", () => {
    const at = (is_end: string) => [{ summary: { kind: "validation", in_sample: {} }, dataset: { is_end } }, { summary: { in_sample: {} }, dataset: { is_end } }, { summary: { kind: "code_grid", in_sample: {} }, dataset: { request: { is_end } } }];
    expect(sawAfter(at("2025-06-30"), "2025-03-31", "nse/NIFTY", "2025-06-30")).toBe(3);
    expect(sawAfter(at("2025-06-30"), "2025-03-31", "nse/NIFTY", "2025-12-31")).toBe(0);
    expect(sawAfter(at("2025-03-31"), "2025-03-31", "nse/NIFTY", "2025-06-30")).toBe(0);
  });

  it("counts a bulk search of the same series that went past the cutoff", () => {
    const bulk = (is_end: string, ideas: string[], status = "done") => ({ summary: { kind: "bulk", status }, dataset: { is_end, ideas } });
    const earlier = [
      bulk("2025-09-30", ["nse/NIFTY/5m"]), bulk("2025-09-30", ["nse/NIFTY/5m@15m"], "queued"),
      bulk("2025-06-30", ["nse/NIFTY/5m"]), bulk("2025-09-30", ["nse/NIFTYBEES/5m"]), bulk("2025-09-30", ["nse/NIFTY/5m"], "failed_to_start"),
      { ...bulk("2026-09-30", ["nse/SENSEX/5m", "nse/NIFTY/5m"]), grid: { ideas: [{}, { start: "2026-01-01" }] } },
    ];
    expect(sawAfter(earlier, "2025-06-30", "nse/NIFTY", "2025-12-31")).toBe(2);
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
