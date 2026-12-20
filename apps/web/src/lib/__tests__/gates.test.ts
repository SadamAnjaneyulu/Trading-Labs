import { describe, expect, it } from "vitest";
import { evaluateGates } from "../gates";
import { DEFAULT_GATES } from "../constants";

describe("evaluateGates", () => {
  it("reports not tested when there is no evidence", () => {
    expect(evaluateGates({}, DEFAULT_GATES)).toMatchObject({ kind: "none" });
  });

  it("never treats missing evidence as a pass", () => {
    const v = evaluateGates({ dsr: 0.99, cost: "pass", oos: "untouched" }, DEFAULT_GATES);
    expect(v.kind).toBe("partial");
    expect(v.untested).toBe(4); // pbo, wfe, null, top5
  });

  it("passes only when every set gate clears", () => {
    const v = evaluateGates({ dsr: 0.96, pbo: 0.1, wfe: 0.6, null: 97, top5: 30, cost: "pass", oos: "untouched" }, DEFAULT_GATES);
    expect(v.kind).toBe("pass");
  });

  it("respects min and max directions at the boundary", () => {
    const at = { dsr: 0.95, pbo: 0.2, wfe: 0.5, null: 95, top5: 50, cost: "pass" as const, oos: "untouched" as const };
    expect(evaluateGates(at, DEFAULT_GATES).kind).toBe("pass");
    expect(evaluateGates({ ...at, pbo: 0.21 }, DEFAULT_GATES).kind).toBe("fail");
    expect(evaluateGates({ ...at, dsr: 0.949 }, DEFAULT_GATES).kind).toBe("fail");
  });

  it("contaminated OOS and failed cost stress are failures", () => {
    expect(evaluateGates({ oos: "contaminated" }, {}).failed).toBe(1);
    expect(evaluateGates({ cost: "fail", oos: "untouched" }, {}).kind).toBe("fail");
  });

  it("turns a gate off when its threshold is empty", () => {
    const v = evaluateGates({ cost: "pass", oos: "untouched" }, { dsr: null, pbo: null, wfe: null, null: null, top5: null });
    expect(v.kind).toBe("pass");
  });
});
