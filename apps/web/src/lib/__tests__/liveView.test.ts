import { describe, expect, it } from "vitest";
import { depthNote, garchNote, moveRange } from "@/lib/live/view";
import type { Forecast } from "@/lib/live/types";

describe("moveRange", () => {
  it("scales annual volatility to the time it is held", () => {
    const { sigma, one, two } = moveRange(24000, 0.16, 1 / 252);
    expect(sigma).toBeCloseTo(0.16 / Math.sqrt(252), 12);
    expect(one[1]).toBeCloseTo(24000 * Math.exp(sigma), 8);
    expect(two[0]).toBeCloseTo(24000 * Math.exp(-2 * sigma), 8);
  });
});

describe("notes", () => {
  const forecast = { vol_to_expiry: 0.1 } as Forecast;
  it("says which side of the price history options sit", () => {
    expect(garchNote(forecast, 0.14)).toContain("dearer than the price history by 4.0 points");
    expect(garchNote(forecast, 0.07)).toContain("cheaper than the price history by 3.0 points");
    expect(garchNote(forecast, 0.105)).toContain("The two are close.");
    expect(garchNote(forecast, null)).toContain("no near the money option IV");
  });
  it("reads the books without claiming a signal", () => {
    expect(depthNote(0.4, -0.3)).toContain("calls show more size bid than offered and puts show more size offered than bid");
    expect(depthNote(0.05, null)).toContain("calls are about balanced and puts show no sizes yet");
    expect(depthNote(0, 0)).toContain("not been tested");
  });
});
