import { describe, expect, it } from "vitest";
import { HEAT, heatRgb, heatText, type Heat } from "@/lib/heat";
import { surfaceExpiries } from "@/lib/live/deribitOptions";
import type { AnalyzedSlice } from "@/lib/live/types";
import { curve, solidFromGrid, solidFromSlices } from "@/lib/solid";

const names = { x: "Strike", y: "Days", z: "IV", unit: "%" };
const slice = (days: number, forward: number, ivs: Record<number, number | null>): AnalyzedSlice => ({
  expiry: `d${days}`, T: days / 365, forward, forward_strikes: 3, atm_iv: 0.2,
  rows: Object.entries(ivs).map(([k, iv]) => ({ strike: Number(k), iv, otm: Number(k) >= forward ? "C" : "P", call: null, put: null })),
});

describe("curve", () => {
  it("passes through every point and never swings past its neighbours", () => {
    const x = [0, 1, 2, 3, 4], y = [50, 20, 19, 19.5, 40], f = curve(x, y);
    x.forEach((v, i) => expect(f(v)).toBe(y[i]));
    for (let i = 0; i < 4; i++) for (let t = 0.05; t < 1; t += 0.05) {
      expect(f(i + t)!).toBeGreaterThanOrEqual(Math.min(y[i], y[i + 1]) - 1e-9);
      expect(f(i + t)!).toBeLessThanOrEqual(Math.max(y[i], y[i + 1]) + 1e-9);
    }
  });
  it("has no value outside the quotes or beside a missing one", () => {
    const f = curve([0, 1, 2, 3], [1, null, 3, 4]);
    expect([f(-0.1), f(3.1), f(0.5), f(1), f(1.5)]).toEqual([null, null, null, null, null]);
    expect(f(2.5)).toBeCloseTo(3.5);
  });
});

describe("the sheet", () => {
  it("holds every quote exactly, at its own strike and expiry", () => {
    const s = solidFromSlices([slice(4, 100, { 80: 0.6, 95: 0.31, 100: 0.3, 120: 0.4 }), slice(25, 102, { 80: 0.4, 102: 0.25, 130: 0.27 })])!;
    expect(s.dots).toHaveLength(7);
    for (const d of s.dots) expect(s.z[s.ys.indexOf(d.y)][s.xs.indexOf(d.x)]).toBeCloseTo(d.v, 9);
    expect(s.xs[0]).toBe(0);
    expect(s.xs.at(-1)).toBe(1);
    expect(s.dots[0].label).toBe("Strike 80 (80.0% of forward) · 4 days · 60.00%");
  });
  it("joins expiries by total variance, on a square root time floor", () => {
    const s = solidFromSlices([slice(4, 100, { 90: 0.4, 110: 0.4 }), slice(16, 100, { 90: 0.2, 110: 0.2 }), slice(36, 100, { 90: 0.2, 110: 0.2 })])!;
    expect(s.yTicks.map((t) => t.at)).toEqual([0, 0.5, 1]);
    // both ends hold 40² × 4 = 20² × 16 of variance, so every day between must hold the same
    s.ys.forEach((y, i) => { if (y < 0.5) expect((s.z[i][0]! ** 2) * (2 + 4 * y) ** 2).toBeCloseTo(6400, 6); });
    expect(s.z.at(-2)![0]).toBeCloseTo(20, 9);
  });
  it("stops where the quotes stop, and leaves a hole at a missing one", () => {
    const s = solidFromSlices([slice(4, 100, { 95: 0.3, 105: 0.3 }), slice(25, 100, { 80: 0.3, 120: 0.3 })])!;
    const mid = s.z[s.line.findIndex((l) => l > 0 && l < 1)];
    expect([mid[0], mid.at(-1)]).toEqual([null, null]);
    expect(mid[s.xs.indexOf(0.5)]).not.toBeNull();
    const g = solidFromGrid({ x: [1, 2, 3], y: [7, 14], z: [[10, null, 12], [10, 11, 12]] }, names, true)!;
    expect(g.z.every((row, i) => g.line[i] === 1 || row.every((v, j) => (g.xs[j] === 0 || g.xs[j] === 1 ? v != null : v == null)))).toBe(true);
  });
  it("blends test results in a straight line, and needs two rows", () => {
    const g = solidFromGrid({ x: [0, 10], y: [0, 10], z: [[0, 10], [20, 30]] }, { ...names, unit: "" }, false)!;
    expect(g.z[0][g.xs.indexOf(0.5)]).toBeCloseTo(5);
    expect(solidFromGrid({ x: [0, 10], y: [1], z: [[0, 10]] }, names, false)).toBeNull();
    expect(solidFromSlices([slice(4, 100, { 95: 0.3, 105: 0.3 })])).toBeNull();
  });
});

it("spreads the near expiries, leaves the far ones out and always keeps the chosen one", () => {
  const now = Date.parse("2026-12-24T00:00:00Z"), at = (days: number) => new Date(now + days * 86_400_000).toISOString();
  const near = [1, 2, 3, 7, 14, 21, 28, 35, 42].map(at), far = [90, 180, 365].map(at), all = [...near, ...far];
  expect(surfaceExpiries(near.slice(0, 4), near[2], 6, now)).toEqual(near.slice(0, 4));
  for (const chosen of near) {
    const got = surfaceExpiries(all, chosen, 6, now);
    expect(got).toContain(chosen);
    expect([got[0], got.at(-1)]).toEqual([near[0], near.at(-1)]);
    expect(got.length).toBeLessThanOrEqual(6);
  }
  expect(surfaceExpiries(all, far[1], 6, now)).toContain(far[1]);
  expect(surfaceExpiries(all, far[1], 6, now)).not.toContain(far[2]);
});

it("prints numbers in the colour that reads best, at least 4.5 to 1 everywhere", () => {
  const light = (c: number[]) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  for (const heat of Object.keys(HEAT) as Heat[]) for (let k = 0; k <= 200; k++) {
    const l = light(heatRgb(heat, k / 200));
    expect(heatText(heat, k / 200) === "white" ? 1.05 / (l + 0.05) : (l + 0.05) / 0.05).toBeGreaterThanOrEqual(4.5);
  }
});
