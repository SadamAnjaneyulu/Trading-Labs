import { describe, expect, it } from "vitest";
import { MAX_STANDING, refusedRule, relevantLessons, standingLessons, standingRule } from "../lessons";

describe("standing rules", () => {
  it("reads a rule the user sets for every later request", () => {
    expect(standingRule("From now on, when I say newest 2 years, hold those back")).toMatch(/^From now on/);
    expect(standingRule("By default test all 5 instruments")).toBeTruthy();
    expect(standingRule("Remember that I never want deep models")).toBeTruthy();
  });
  it("leaves ordinary requests alone, strategy words with always included", () => {
    expect(standingRule("Test a 15 minute range breakout on Nifty")).toBeNull();
    expect(standingRule("Always buy the call when Nifty breaks the range")).toBeNull();
    expect(standingRule(`From now on ${"x".repeat(300)}`)).toBeNull();
  });
  it("keeps a rule that names metrics to show, never one that states a result", () => {
    expect(refusedRule("From now on show only total trades, win rate, profit factor, Sharpe, return, max drawdown and trades a day")).toBeNull();
    expect(refusedRule("Remember that Sharpe was 2.1 on the gap fade")).toMatch(/not what a test found/);
    expect(refusedRule("From now on remember it made money on Fridays")).toMatch(/not what a test found/);
  });
  it("sends every standing rule, up to the cap, besides the lessons that fit", () => {
    const rows = [
      ...Array.from({ length: 7 }, (_, i) => ({ asked: "x", text: `rule ${i}`, always: true })),
      { asked: "test the nifty gap fade", text: "gap means the open against the prior close", always: false },
    ];
    expect(standingLessons(rows)).toHaveLength(MAX_STANDING);
    expect(standingLessons(rows)[0]).toBe("Standing rule: rule 0");
    expect(relevantLessons(rows.filter((r) => !r.always), "nifty gap fade test")).toEqual(["gap means the open against the prior close"]);
  });
});
