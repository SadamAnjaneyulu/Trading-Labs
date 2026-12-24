import { describe, expect, it } from "vitest";
import { chainLine, dayMove, endAbove, movedToday, normalCdf, touchChance, volLine } from "@/lib/live/read";
import { pastPaths, spread, usualAhead } from "@/lib/live/paths";
import { nearExpiries } from "@/lib/live/view";
import type { AnalyzedSlice, Row } from "@/lib/live/types";

const row = (strike: number, miss: number): Row => ({
  strike, iv: 0.12, otm: strike >= 25000 ? "C" : "P", call: null, put: null,
  fair: { price: 100, iv: 0.12, mispricing: miss, half_spread: 0.5, beyond_spread: Math.abs(miss) > 0.5, iv_points: miss / 10 },
});
const slice = (misses: number[], skew?: number): AnalyzedSlice => ({
  expiry: "2026-12-30", T: 6 / 365, forward: 25000, forward_strikes: 3, atm_iv: 0.12, curve: { quotes: 20, rmse_vol_points: 0.1 },
  rows: misses.map((m, i) => row(24900 + 100 * i, m)),
  ...(skew == null ? {} : { skew: { skew, put: 0.13, call: 0.11, put_strike: 24600, call_strike: 25400 } }),
}) as AnalyzedSlice;

describe("odds read off a live price", () => {
  it("has a normal curve that is right at known points", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 5);
  });

  it("gives touch odds about twice the odds of ending beyond a level, and certainty at the price itself", () => {
    const sigma = 0.02;
    expect(touchChance(25000, 25000, sigma)).toBe(1);
    const level = 25000 * Math.exp(sigma);          // one standard deviation up
    expect(touchChance(25000, level, sigma)).toBeCloseTo(0.3142, 3);
    expect(endAbove(25000, level, sigma)).toBeGreaterThan(0.15);
    expect(endAbove(25000, level, sigma)).toBeLessThan(0.16);
    expect(touchChance(25000, level, 0)).toBe(0);
  });

  it("starts touch odds at today's price even when the forward is higher", () => {
    // The forward sits 0.5% above the price. A level at the forward has not been touched yet.
    const got = touchChance(25000, 25125, 0.02, 25125);
    expect(got).toBeLessThan(1);
    expect(got).toBeGreaterThan(touchChance(25000, 25125, 0.02));
    expect(got).toBeGreaterThanOrEqual(endAbove(25125, 25125, 0.02));
  });

  it("says how much of a usual day has been used", () => {
    const got = movedToday(25100, 25000, 0.008);
    expect(got.move).toBeCloseTo(Math.log(1.004), 8);
    expect(got.used).toBeCloseTo(Math.log(1.004) / 0.008, 8);
  });

  it("spreads the volatility to expiry over the trading days left, and caps at the time left", () => {
    expect(dayMove(0.12, 6 / 365, 4, 252)).toBeCloseTo(0.12 * Math.sqrt(6 / 365 / 4), 10);
    expect(dayMove(0.12, 0.3 / 365, null, 252)).toBeCloseTo(0.12 * Math.sqrt(0.3 / 365), 10);
  });
});

describe("the plain lines", () => {
  it("names the strike that stands out, or says none does", () => {
    expect(chainLine(slice([0.1, 0.1, 0.1, 0.1]))).toMatch(/nothing stands out/);
    const one = chainLine(slice([0.1, 0.1, 0.1, -3]));
    expect(one).toContain("25,200 call");
    expect(one).toMatch(/3\.00 below/);
    expect(one).toMatch(/not been tested/);
    expect(chainLine(slice([2, 2, 2, 2]))).toMatch(/No clean read/);
  });

  it("states the priced day move and which side costs more", () => {
    expect(volLine(slice([0.1], 0.1), 0.008)).toContain("±200 points (±0.80%)");
    expect(volLine(slice([0.1], 0.1), 0.008)).toMatch(/insure against a fall/);
    expect(volLine(slice([0.1], -0.1), 0.008)).toMatch(/calls cost more/i);
    expect(volLine(slice([0.1]), 0.008)).not.toMatch(/cost more/);
  });

  it("keeps only near expiries, but never fewer than asked", () => {
    const now = Date.parse("2026-12-24T06:00:00Z");
    const all = ["2026-12-30", "2027-01-27", "2027-02-24", "2027-06-30"];
    expect(nearExpiries(all, 2, now)).toEqual(["2026-12-30", "2027-01-27"]);
    expect(nearExpiries(all.slice(2), 1, now)).toEqual(["2027-02-24"]);
  });
});

describe("projections from the price now", () => {
  const fit = { omega: 2e-6, alpha: 0.1, beta: 0.85, persistence: 0.95, mu: 0, next_var: 6.4e-5 };

  it("moves tomorrow's usual size with how far today has gone", () => {
    const quiet = usualAhead(fit, 0, 30), wild = usualAhead(fit, -0.03, 30);
    expect(quiet[0]).toBeCloseTo(Math.sqrt(2e-6 + 0.85 * 6.4e-5), 10);
    expect(wild[0]).toBeCloseTo(Math.sqrt(2e-6 + 0.1 * 0.0009 + 0.85 * 6.4e-5), 10);
    // Both drift back toward the long run level, 2e-6 / 0.05.
    expect(wild.at(-1)!).toBeLessThan(wild[0]);
    for (const path of [quiet, wild]) expect(Math.abs(path.at(-1)! - Math.sqrt(4e-5))).toBeLessThan(Math.abs(path[0] - Math.sqrt(4e-5)));
  });

  it("draws the same paths from past days each time, centred on the price", () => {
    const closes = Array.from({ length: 300 }, (_, i) => 100 * Math.exp(0.01 * Math.sin(i * 1.7) + 0.0005 * i));
    const a = pastPaths(closes, 10, 500, 7), b = pastPaths(closes, 10, 500, 7);
    expect(a).toHaveLength(500);
    expect(a[0]).toHaveLength(10);
    expect(a).toEqual(b);
    const [low, middle, high] = spread(a, 9, [0.05, 0.5, 0.95]);
    expect(low).toBeLessThan(0);
    expect(high).toBeGreaterThan(0);
    expect(Math.abs(middle)).toBeLessThan(0.01);         // the past rise is taken out
    expect(pastPaths(closes.slice(0, 40), 10, 10, 7)).toEqual([]);
  });
});
