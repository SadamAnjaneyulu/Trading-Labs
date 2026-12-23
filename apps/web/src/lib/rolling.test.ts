import { describe, expect, it } from "vitest";
import { rollingMean } from "./rolling";

describe("rollingMean", () => {
  it("averages each full window with a band from its own spread", () => {
    const r = rollingMean([1, 3, 5, 5], 2);
    expect(r.mean).toEqual([2, 4, 5]);
    expect(r.high[0] - r.mean[0]).toBeCloseTo(1.96, 10); // sd of 1 and 3 is √2, so sd/√2 is 1
    expect(r.low[2]).toBe(5);
  });
  it("gives nothing before one full window", () => {
    expect(rollingMean([1, 2], 3).mean).toEqual([]);
  });
});
