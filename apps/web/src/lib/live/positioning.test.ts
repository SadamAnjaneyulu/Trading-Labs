import { describe, expect, it } from "vitest";
import { action, changes, gammaShare, levels, nearShare, totals, volChange } from "./positioning";
import type { AnalyzedSlice, Side } from "./types";

const side = (oi: number, oi_change: number, iv: number, iv_prev: number, gamma = 0.001): Side => ({ mid: 10, iv, iv_prev, oi, oi_change, gamma });
const slice = {
  expiry: "2026-12-29T15:30:00+05:30", T: 0.02, forward: 100, forward_strikes: 5, atm_iv: 0.12,
  rows: [
    { strike: 95, iv: 0.14, otm: "P", call: side(10, 0, 0.2, 0.2), put: side(900, 300, 0.14, 0.15) },
    { strike: 100, iv: 0.12, otm: "C", call: side(500, -200, 0.12, 0.11, 0.004), put: side(400, 50, 0.13, 0.11, 0.004) },
    { strike: 105, iv: 0.11, otm: "C", call: side(800, 100, 0.11, 0.111), put: null },
  ],
} as unknown as AnalyzedSlice;

describe("positioning", () => {
  it("reads the four cases from open interest and volatility", () => {
    expect(action(side(1, 5, 0, 0), -0.01)).toBe("written");
    expect(action(side(1, 5, 0, 0), 0.01)).toBe("bought");
    expect(action(side(1, -5, 0, 0), 0.01)).toBe("writers_out");
    expect(action(side(1, -5, 0, 0), -0.01)).toBe("buyers_out");
    expect(action(side(1, 5, 0, 0), 0.001)).toBe("unclear");
    expect(action(side(1, 0, 0, 0), 0.01)).toBeNull();
    expect(action(side(1, 5, 0, 0), null)).toBeNull();
  });

  it("takes each strike's volatility from its out of the money side", () => {
    expect(volChange(slice.rows[1])).toBeCloseTo(0.01);
    const list = changes(slice);
    expect(list.map((c) => [c.strike, c.right, c.action])).toEqual([
      [95, "put", "written"], [100, "call", "writers_out"], [105, "call", "unclear"], [100, "put", "bought"],
    ]);
  });

  it("finds the busiest strikes on each side of the price", () => {
    expect(levels(slice, "call").map((l) => l.strike)).toEqual([105, 100]);
    expect(levels(slice, "put").map((l) => l.strike)).toEqual([95, 100]);
    expect(totals(slice)).toEqual({ call: -100, put: 350 });
  });

  it("shares out gamma times open interest", () => {
    const shares = gammaShare(slice);
    expect(shares.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1);
    expect(nearShare(slice, shares)).toBeCloseTo((0.004 * 900) / (0.001 * 910 + 0.004 * 900 + 0.001 * 800));
  });
});
