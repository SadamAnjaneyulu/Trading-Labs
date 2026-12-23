import { describe, expect, it } from "vitest";
import { headline } from "./Positioning";

const change = { strike: 25000, right: "call" as const, oi: 500, change: 100, vol: null, action: null };

describe("headline", () => {
  it("says a volatility it cannot compare is unknown, not unmoved", () => {
    expect(headline(change)).toContain("cannot be compared");
    expect(headline({ ...change, action: "unclear", vol: 0.001 })).toContain("barely moved");
    expect(headline({ ...change, action: "written", vol: -0.01 })).toContain("new selling");
  });
});
