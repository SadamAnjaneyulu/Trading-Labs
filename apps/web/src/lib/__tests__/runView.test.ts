import { describe, expect, it } from "vitest";
import { checkRows, glance, monthlyReturns, sameResult, verdict } from "@/lib/runView";

const m = (return_pct: number, total_trades = 10) => ({ total_trades, win_rate: 40, profit_factor: 0.8, sharpe: return_pct / 10, return_pct, max_drawdown_pct: 5, trades_per_day: 1 });
const limits = { dsr: 0.95, pbo: 0.2, wfe: 0.5, null: 95, top5: 50 };

describe("the one line about a run", () => {
  it("counts the versions that lose money without ranking them", () => {
    expect(verdict({ kind: "backtest", rows: [{ metrics: m(-3) }, { metrics: m(-1) }] })).toEqual({ bad: true, text: "All 2 versions lose money. Out of sample has not been run." });
    expect(verdict({ kind: "backtest", rows: [{ metrics: m(4) }, { metrics: m(-1) }] })).toEqual({ bad: false, text: "1 of 2 versions loses money. Out of sample has not been run." });
    expect(verdict({ kind: "validation", rows: [{ in_sample: m(4), out_of_sample: m(-1) }] })).toEqual({ bad: true, text: "In sample this version does not lose money. Out of sample it loses money." });
    expect(verdict({ kind: "backtest", rows: [{ metrics: m(0, 0) }] })).toEqual({ bad: true, text: "No version made a trade." });
    expect(verdict({ kind: "time_profile" })).toBeNull();
  });
});

describe("checks of one combination", () => {
  const validation = {
    kind: "validation", rows: [{ in_sample: m(1), out_of_sample: m(2), dsr: 0.2 }, { in_sample: m(1), out_of_sample: m(2), dsr: 0.97 }],
    pbo: { pbo: 0.5 }, walk_forward: null, oos_looks_before: 0,
  };
  const by = (rows: ReturnType<typeof checkRows>) => Object.fromEntries(rows.map((r) => [r.label, [r.value, r.state]]));

  it("grades the chosen combination against the user's limits and leaves the rest not run", () => {
    const r = by(checkRows(validation, 2, limits));
    expect(r["Deflated Sharpe at least 0.95"]).toEqual(["0.970", "pass"]);
    expect(r["Probability of overfitting at most 0.2"]).toEqual(["0.500", "fail"]);
    expect(r["Walk forward efficiency at least 0.5"]).toEqual(["", "not run"]);
    expect(r["Null percentile at least 95%"]).toEqual(["", "not run"]);
    expect(r["Out of sample"]).toEqual(["Sharpe 0.20, return 2.00%", "first look"]);
    expect(r["Cost and slippage stress"]).toEqual(["", "not run"]);
  });
  it("says walk forward ran when its ratio is undefined, not that it was not run", () => {
    const ran = { ...validation, walk_forward: { efficiency: { wfe: null } } };
    expect(by(checkRows(ran, 1, limits))["Walk forward efficiency at least 0.5"]).toEqual(["n/a, the chosen versions lost money or broke even on their training windows", "no value"]);
    const noFold = { ...validation, walk_forward: { efficiency: null } };
    expect(by(checkRows(noFold, 1, limits))["Walk forward efficiency at least 0.5"]).toEqual(["n/a, no version traded in any training window", "no value"]);
  });
  it("fails out of sample that was looked at before, and never passes it", () => {
    expect(by(checkRows({ ...validation, oos_looks_before: 3 }, 1, limits))["Out of sample"]).toEqual(["looked at 3 times before", "fail"]);
  });
  it("shows a value without a verdict when the user set no limit, and cost stress as the user's call", () => {
    const stressed = { ...validation, rows: [{ ...validation.rows[0], cost_stress: [{ extra_cost_per_trade: 500, in_sample: m(-4), out_of_sample: m(-6) }] }] };
    const r = by(checkRows(stressed, 1, { ...limits, dsr: null }));
    expect(r["Deflated Sharpe"]).toEqual(["0.200", "no limit"]);
    expect(r["Cost and slippage stress"]).toEqual(["+500: in sample Sharpe -0.40, out of sample -0.60", "your call"]);
  });
  it("has nothing but not run for a plain backtest", () => {
    expect(checkRows({ kind: "backtest", rows: [{ metrics: m(1) }] }, 1, limits).every((r) => r.state === "not run")).toBe(true);
  });
});

it("adds up each month's profit on the starting capital", () => {
  expect(monthlyReturns([{ exit_ts: "2026-01-02T10:00", pnl: 100 }, { exit_ts: "2026-01-30T10:00", pnl: -50 }, { exit_ts: "2026-02-02T10:00", pnl: -200 }], 1000)).toEqual([
    { month: "2026-01", pct: 5 }, { month: "2026-02", pct: -20 },
  ]);
});

it("says a rebuilt result matches only when trades, Sharpe and return are equal", () => {
  expect(sameResult(m(-3), { ...m(-3) })).toBe(true);
  expect(sameResult(m(-3), m(-3, 11))).toBe(false);
  expect(sameResult(m(-3), { ...m(-3), sharpe: -0.31 })).toBe(false);
  expect(sameResult({ ...m(0, 0), sharpe: null }, { ...m(0, 0), sharpe: null })).toBe(true);
});

describe("the figures a list shows", () => {
  it("shows a run of one version and never picks one out of a search", () => {
    expect(glance({ kind: "backtest", rows: [{ metrics: m(4) }] })).toMatchObject({ sharpe: 0.4, profit_factor: 0.8, max_drawdown_pct: 5, total_trades: 10 });
    expect(glance({ kind: "backtest", rows: [{ metrics: m(4) }, { metrics: m(-1) }] })).toBeNull();
    expect(glance({ kind: "time_profile" })).toBeNull();
    expect(glance({ kind: "validation", rows: [{ in_sample: m(4), out_of_sample: m(-1) }] })).toMatchObject({ sharpe: 0.4, inSample: true });
    expect(glance({ kind: "backtest", rows: [{ metrics: m(4) }] })?.inSample).toBeUndefined();
  });
  it("counts the passed tests and draws the running total to its last trade", () => {
    const g = glance({ kind: "checks", report: { metrics: m(4) }, steps: [{ status: "pass" }, { status: "fail" }, { status: "not_run" }], curve: Array.from({ length: 200 }, () => ({ pnl: 1 })) });
    expect(g).toMatchObject({ steps: 3, passed: 1, failed: true });
    expect(g!.line).toHaveLength(48);
    expect(g!.line!.at(-1)).toBe(200);
  });
});
