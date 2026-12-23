import { describe, expect, it } from "vitest";
import { lotsFor } from "./size";

describe("lots from the expected move", () => {
  it("rounds down to whole lots", () => {
    expect(lotsFor(10_000, 100, 30)).toEqual({ perLot: 3000, lots: 3 });
  });
  it("says none when one lot risks more than allowed", () => {
    expect(lotsFor(1000, 100, 30)).toEqual({ perLot: 3000, lots: 0 });
  });
  it("gives nothing until both inputs are usable", () => {
    for (const [risk, lot] of [[NaN, 30], [0, 30], [5000, 0], [5000, 2.5], [Infinity, 30]]) expect(lotsFor(risk, 100, lot)).toBeNull();
  });
});
