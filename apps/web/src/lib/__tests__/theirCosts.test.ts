import { describe, expect, it } from "vitest";
import { theirCosts } from "../theirCosts";

const sent = { execution: { point_value: 65, fee_pct: 0.1, cost_per_contract: 990, slippage_points: 0.5 } };

describe("costs a model sends", () => {
  it("are dropped unless the user wrote them, even when the words mention a lot or costs", () => {
    for (const words of ["sl 50 points, take the mid of a 2SD band", "Use 1 lot and include costs and slippage", "stop 50, slippage as usual, 2SD"])
      expect(theirCosts(sent, words).execution).toEqual({ point_value: 65 });
  });
  it("are kept when the user gave the number", () => {
    expect(theirCosts(sent, "cost 990 per lot, fee 0.1% and slippage 0.5 points").execution).toEqual(sent.execution);
    expect(theirCosts({ execution: { cost_per_contract: 0, slippage_points: 0 } }, "no costs and zero slippage").execution).toEqual({ cost_per_contract: 0, slippage_points: 0 });
  });
  it("are dropped in every idea and queued call", () => {
    expect(theirCosts({ ideas: [sent] }, "test it").ideas[0].execution).toEqual({ point_value: 65 });
    expect(theirCosts({ args: sent }, "test it").args.execution).toEqual({ point_value: 65 });
  });
});
