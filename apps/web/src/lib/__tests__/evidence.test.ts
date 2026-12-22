import { describe, expect, it } from "vitest";
import { lotWarning } from "../baseCosts";
import { evidence, notChecked } from "../evidence";
import { proof, storedResult } from "../storedRun";

const step = (tool: string, ok = true, runId?: string) => ({ tool, ok, args: {}, ...(runId ? { runId } : {}) });

describe("what stands behind an answer", () => {
  it("is tested only when a test tool succeeded", () => {
    expect(evidence([step("time_of_day_profile", true, "r1")])).toEqual({ kind: "tested", runIds: ["r1"] });
    expect(evidence([step("list_market_data"), step("run_backtest", false)])).toEqual({ kind: "untested" });
    expect(evidence([step("check_strategy_code", true, "r2")])).toEqual({ kind: "untested" });
    expect(evidence([step("get_research_run")])).toEqual({ kind: "untested" });
    expect(evidence([step("start_bulk_backtest")])).toEqual({ kind: "queued" });
    expect(evidence(undefined)).toEqual({ kind: "untested" });
    const job = (tool: string) => ({ ...step("get_job", true, "r3"), result: { tool, status: "done" } });
    expect(evidence([job("check_strategy_code")])).toEqual({ kind: "untested" });
    expect(evidence([job("run_backtest")])).toEqual({ kind: "tested", runIds: ["r3"] });
  });
  it("says a single backtest is in sample", () => {
    expect(notChecked("run_backtest", {})).toMatch(/In sample only/);
  });
});

describe("lot size", () => {
  it("is questioned when it differs from the published one", () => {
    expect(lotWarning("NIFTY", { point_value: 50 })).toMatch(/published value for NIFTY is 65/);
    expect(lotWarning("NIFTY", { point_value: 65 })).toBeNull();
    expect(lotWarning("BTCUSDT", { point_value: 1 })).toBeNull();
  });
});

describe("stored runs", () => {
  it("rebuild a backtest card from the saved numbers alone", () => {
    const card = storedResult({ combinations: 1, summary: { kind: "backtest", template: "gap", rows: [{}] }, dataset: { bars: 10, from: "a", to: "b", execution: { capital: 1 } } });
    expect(card).toMatchObject({ tool: "run_backtest", result: { bars: 10, first_session: "a", trades: null } });
  });
  it("show the data fingerprint", () => {
    expect(proof({ fingerprint: { data: { rows: 105120, sha256: "bb3" } } })).toEqual([["Data rows read", "105,120"], ["Data fingerprint (sha256)", "bb3"]]);
    expect(proof({})).toEqual([]);
  });
});
