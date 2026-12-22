import { describe, expect, it } from "vitest";
import { evidenceFromRun } from "@/lib/runEvidence";
import { keepJudgements } from "@/lib/runEvidence";

const seven = { total_trades: 245, win_rate: 46.1, profit_factor: 0.62, profit_factor_infinite: false, sharpe: -3.18, return_pct: -25.98, max_drawdown_pct: 29.18, trades_per_day: 0.94 };
const row = (dsr: number | null) => ({ params: {}, in_sample: seven, out_of_sample: seven, dsr });
const validation = (rows: unknown[], extra: object = {}) => ({
  id: "run1", summary: { kind: "validation", rows, pbo: { pbo: 0.1 }, walk_forward: { efficiency: { wfe: 0.8 } }, deflated_sharpe: { n_trials: 7 }, oos_looks_before: 0, ...extra },
});

it("fills metrics and checks from the chosen combination, and never passes the locked out of sample gate itself", () => {
  const r = evidenceFromRun(validation([row(0.2), row(0.97)]), 2);
  expect(r).toEqual({
    backtest: { trades: 245, win: 46.1, pf: 0.62, pfInfinite: false, sharpe: -3.18, ret: -25.98, dd: 29.18, tpd: 0.94 },
    validation: { dsr: 0.97, pbo: 0.1, wfe: 0.8, trials: 7, oos: "", from: { backtest: "run1", dsr: "run1", pbo: "run1", wfe: "run1", trials: "run1" } },
  });
});

it("never picks a combination for the user", () => {
  expect(evidenceFromRun(validation([row(0.2), row(0.97)]))).toEqual({ error: "This run has 2 combinations. Choose which one the strategy is." });
  expect(evidenceFromRun(validation([row(0.2)]), 3)).toEqual({ error: "That combination is not in this run." });
});

it("marks a window that was looked at before as contaminated and leaves skipped checks empty", () => {
  const r = evidenceFromRun(validation([row(null)], { oos_looks_before: 2, pbo: { skipped: "needs 2" }, walk_forward: null }));
  expect(r).toMatchObject({ validation: { oos: "contaminated", dsr: null, pbo: null, wfe: null } });
});

it("takes only metrics from a plain backtest", () => {
  const r = evidenceFromRun({ id: "run2", summary: { kind: "backtest", rows: [{ params: {}, metrics: { ...seven, dsr: 0.99 } }] } });
  expect(r).toMatchObject({ backtest: { sharpe: -3.18 }, validation: {} });
});

it("refuses runs that are not strategy tests or lost their rows", () => {
  expect(evidenceFromRun({ id: "x", summary: { kind: "time_profile" } })).toEqual({ error: "Only a tested idea, backtest or validation run can fill a strategy." });
  expect(evidenceFromRun({ id: "x", summary: { kind: "validation" } })).toEqual({ error: "This run was stored without its rows. Run it again with fewer combinations." });
});

it("lets the user set only their own judgements, never a computed number", () => {
  const stored = { dsr: 0.4, oos: "contaminated" as const, from: { dsr: "run1", oos: "run1" } };
  expect(keepJudgements(stored, { dsr: 0.99, pbo: 0, cost: "pass", cross: "na", oos: "untouched", from: {} })).toEqual({ ...stored, cost: "pass", cross: "na" });
  expect(keepJudgements({}, { dsr: 0.99, oos: "untouched" })).toEqual({ oos: "untouched" });
});

describe("runs of AI written code", () => {
  const m = { total_trades: 4, win_rate: 50, profit_factor: 1.1, sharpe: 0.3, return_pct: 1, max_drawdown_pct: 2, trades_per_day: 1 };
  it("fills metrics only from a single run, because its trial count came with the request", () => {
    const e = evidenceFromRun({ id: "c", summary: { kind: "code", score: { all: { ...m, dsr: 0.99 }, n_trials: 1 } } });
    expect(e).toMatchObject({ backtest: { trades: 4, sharpe: 0.3 }, validation: {} });
  });
  it("treats a parameter grid like a backtest or a validation, by what its rows hold", () => {
    expect(evidenceFromRun({ id: "g", summary: { kind: "code_grid", rows: [{ params: {}, metrics: m }] } })).toMatchObject({ validation: {} });
    expect(evidenceFromRun({ id: "g", summary: { kind: "code_grid", rows: [{ params: {}, in_sample: m, dsr: 0.5 }], deflated_sharpe: { n_trials: 1 } } })).toMatchObject({ validation: { dsr: 0.5, trials: 1, from: { dsr: "g" } } });
  });
});

it("fills a strategy from a tested idea, with the numbers of its own steps", () => {
  const metrics = { total_trades: 40, win_rate: 55, profit_factor: 1.4, sharpe: 1.1, return_pct: 9, max_drawdown_pct: 4, trades_per_day: 0.2 };
  const summary = { kind: "checks", is_idea: true, report: { metrics, dsr: 0.7, pbo: null, n_trials: 12 }, steps: [{ key: "walk_forward", status: "pass", checks: [{ name: "wfe", value: 0.6 }, { name: "null", value: 97 }, { name: "top5", value: 41 }] }, { key: "held_back", status: "contaminated", checks: [] }] };
  const r = evidenceFromRun({ id: "i", summary });
  expect(r).toMatchObject({ backtest: { trades: 40, sharpe: 1.1 }, validation: { dsr: 0.7, pbo: null, wfe: 0.6, null: 97, top5: 41, trials: 12, oos: "contaminated", from: { backtest: "i", dsr: "i", wfe: "i", null: "i", top5: "i", trials: "i", oos: "i" } } });
  expect(evidenceFromRun({ id: "x", summary: { ...summary, is_idea: undefined } })).toHaveProperty("error");
});
