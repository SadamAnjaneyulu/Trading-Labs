import { describe, expect, it } from "vitest";
import { atr, bollinger, openingRange, rsi } from "../live/indicators";

describe("chart indicators", () => {
  it("RSI is 100 when every close rises and 50 when nothing moves", () => {
    expect(rsi([1, 2, 3, 4, 5, 6], 3).slice(3)).toEqual([100, 100, 100]);
    expect(rsi([5, 5, 5, 5, 5], 3)[4]).toBe(50);
    expect(rsi([1, 2, 3], 3).every((x) => x === undefined)).toBe(true);
  });
  it("RSI matches Wilder's smoothing by hand", () => {
    // changes +1, -1, +2 then -1: first average gain (1+0+2)/3 = 1, loss 1/3; then gain 2/3, loss (2/3+1)/3 = 5/9
    const r = rsi([10, 11, 10, 12, 11], 3);
    expect(r[3]).toBeCloseTo(75, 6);
    expect(r[4]).toBeCloseTo(100 - 100 / (1 + (2 / 3) / (5 / 9)), 6);
  });
  it("ATR uses the true range across gaps", () => {
    const bars = [{ high: 10, low: 9, close: 9.5 }, { high: 12, low: 11, close: 11.5 }, { high: 11.6, low: 11, close: 11.2 }];
    // true ranges 1, 2.5 (gap up from 9.5), 0.6
    const a = atr(bars, 2);
    expect(a[0]).toBeUndefined();
    expect(a[1]).toBeCloseTo(1.75, 9);
    expect(a[2]).toBeCloseTo((1.75 + 0.6) / 2, 9);
  });
  it("Bollinger bands use the population deviation", () => {
    const b = bollinger([1, 2, 3], 3, 2);
    expect(b[1]).toEqual({});
    expect(b[2].mid).toBe(2);
    expect(b[2].up).toBeCloseTo(2 + 2 * Math.sqrt(2 / 3), 9);
  });
  it("opening range waits for its minutes to pass", () => {
    const bar = (m: number, high: number, low: number) => ({ at: m * 60_000, open: low, high, low, close: high });
    expect(openingRange([bar(0, 5, 4), bar(1, 6, 3)], 15)).toBeNull();
    const day = Array.from({ length: 20 }, (_, m) => bar(m, m === 3 ? 9 : 5, m === 7 ? 1 : 4));
    expect(openingRange(day, 15)).toEqual({ high: 9, low: 1 });
  });
});
