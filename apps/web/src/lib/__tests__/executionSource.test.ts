import { describe, expect, it } from "vitest";
import { checkExecution } from "@/lib/research/executionSource";

const ex = { point_value: 65, contracts: 1, cost_per_contract: 990, slippage_points: 0.1, intrabar: "stop_first", capital: 500000 };

describe("where each execution setting came from", () => {
  it("refuses a point value that differs from the published lot when nothing is saved", () => {
    expect(checkExecution("NIFTY", { ...ex, point_value: 50 }, null)).toEqual({
      error: "NIFTY point value is 65 (published base cost). You sent 50. Use 65, or save an instrument with your own value on the Data page.",
    });
  });
  it("lets the user's saved instrument override the published value", () => {
    expect(checkExecution("NIFTY", ex, { pointValue: 75 })).toEqual({
      error: "NIFTY point value is 75 (your saved instrument). You sent 65. Use 75, or change the instrument on the Data page.",
    });
    expect(checkExecution("NIFTY", { ...ex, point_value: 75, contracts: 2 }, { pointValue: 75, contracts: 2, capital: 100 })).toMatchObject({
      sources: { point_value: "saved instrument", contracts: "saved instrument", capital: "given in the request", cost_per_contract: "published base cost" },
    });
  });
  it("labels settings for a symbol with no known value as given in the request", () => {
    expect(checkExecution("BTCUSDT", { ...ex, point_value: 1 }, null)).toMatchObject({ sources: { point_value: "given in the request", intrabar: "given in the request" } });
  });
});
