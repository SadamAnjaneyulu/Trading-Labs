import { describe, expect, it } from "vitest";
import { ahead, buildModel, grid, GRID, place, race, random, simulate, toSessions, type Model, type PriceBar } from "@/lib/live/intraday";
import { spread } from "@/lib/live/paths";

const MINUTE = 60_000;
/** 09:15 IST on the `d`th weekday after 1 Jan 2026. */
function openOf(d: number) {
  let at = Date.parse("2026-01-05T09:15:00+05:30");
  for (let n = 0; n < d; n++) do at += 86_400_000; while ([0, 6].includes(new Date(at).getUTCDay()));
  return at;
}

/** Sessions of 5 minute bars: a random walk, three times as wild in the first six steps. */
function bars(days: number, seed = 1): PriceBar[] {
  const next = random(seed), out: PriceBar[] = [];
  let price = 25_000;
  for (let d = 0; d < days; d++) {
    price *= Math.exp(0.004 * (next() - 0.5));                // overnight gap
    for (let k = 0; k < GRID.india.slots; k++) {
      const open = price;
      price *= Math.exp((next() - 0.5) * (k < 6 ? 0.003 : 0.001));
      out.push({ at: openOf(d) + 5 * k * MINUTE, open, close: price });
    }
  }
  return out;
}

const total = (v: number[]) => v.reduce((s, x) => s + x, 0);

describe("sessions", () => {
  it("places bars in India's day and leaves out the pre-open", () => {
    expect(place(Date.parse("2026-12-24T09:15:00+05:30"), "india")).toEqual({ day: "2026-12-24", slot: 0 });
    expect(place(Date.parse("2026-12-24T15:29:00+05:30"), "india")).toEqual({ day: "2026-12-24", slot: 74 });
    expect(place(Date.parse("2026-12-24T09:05:00+05:30"), "india").slot).toBeNull();
    expect(place(Date.parse("2026-12-24T23:45:00Z"), "crypto")).toEqual({ day: "2026-12-24", slot: 47 });
  });

  it("gathers one minute bars into steps, the first move from the open", () => {
    const at = Date.parse("2026-12-24T09:15:00+05:30");
    const [s] = toSessions([0, 1, 5, 15].map((m, i) => ({ at: at + m * MINUTE, open: 100 + i, close: 101 + i })), "india");
    expect(s.count).toBe(3);
    expect(s.open).toBe(100);
    expect(s.closes.slice(0, 4)).toEqual([102, 103, null, 104]);
    expect(total(s.moves)).toBeCloseTo(Math.log(104 / 100), 12);
  });
});

describe("the model", () => {
  const model = buildModel(toSessions(bars(34), "india"), "india")!;

  it("shares the day out, more of it to the wild first half hour", () => {
    expect(total(model.weights)).toBeCloseTo(1, 3);
    expect(total(model.weights.slice(0, 6)) / 6).toBeGreaterThan(4 * (total(model.weights.slice(6)) / 69));
    expect(model.inside).toBeGreaterThan(0.5);
    expect(model.inside).toBeLessThan(1);
    expect(model.days).toBe(34);
  });

  it("leaves a hole in the data out of the overnight jump", () => {
    const sessions = toSessions(bars(34), "india");
    // The last ten days moved two months on, with one wild open after the hole.
    const later = sessions.map((s, i) => (i < 24 ? s : { ...s, day: new Date(Date.parse(s.day) + 60 * 86_400_000).toISOString().slice(0, 10) }));
    later[24] = { ...later[24], open: later[23].close * 1.2 };
    expect(buildModel(later, "india")!.inside).toBeCloseTo(buildModel(sessions.map((s, i) => (i === 24 ? { ...s, open: later[23].close } : s)), "india")!.inside, 1);
  });

  it("needs ten full sessions", () => {
    expect(buildModel(toSessions(bars(9), "india"), "india")).toBeNull();
  });

  it("scales what is left by how hot today has run, half weight", () => {
    const day = 1e-4, quiet = ahead(model, day, [], 0, 0);
    expect(quiet.heat).toBe(1);
    expect(total(quiet.vars)).toBeCloseTo(day, 6);
    const usual = day * total(model.weights.slice(0, 10)), moves = Array(10).fill(Math.sqrt((3 * usual) / 10));
    const hot = ahead(model, day, moves, 10, 0);
    expect(hot.heat).toBeCloseTo(3, 9);
    expect(total(hot.vars)).toBeCloseTo(2 * day * total(model.weights.slice(10)), 12);
    expect(total(ahead(model, day, moves, 10, 0.5).vars)).toBeLessThan(total(hot.vars));
  });

  it("draws paths as wide as the variance asked for, with no drift", () => {
    const day = 1e-4, paths = simulate(model, ahead(model, day, [], 0, 0).vars, 4000, 7);
    const ends = paths.moves.map((p) => p[p.length - 1]);
    const mean = total(ends) / ends.length;
    expect(Math.abs(mean)).toBeLessThan(0.001);
    expect(Math.sqrt(total(ends.map((e) => (e - mean) ** 2)) / ends.length) / Math.sqrt(day)).toBeGreaterThan(0.85);
    expect(Math.sqrt(total(ends.map((e) => (e - mean) ** 2)) / ends.length) / Math.sqrt(day)).toBeLessThan(1.15);
    const [low, high] = spread(paths.moves, 74, [0.05, 0.95]);
    expect(low).toBeLessThan(0);
    expect(high).toBeGreaterThan(0);
  });
});

describe("target and stop", () => {
  // A plain walk: one past day of equal coin flips, so the odds have a known answer.
  const flips: Model = {
    weights: Array(75).fill(1 / 75), inside: 1, days: 20, block: 1, scales: Array(20).fill(1),
    // Half the days are up and half down at every step, so there is no drift.
    shocks: Array.from({ length: 20 }, (_, d) => Array<number>(75).fill(d < 10 ? 1 : -1)),
  };
  const vars = Array(75).fill(4e-6), paths = simulate(flips, vars, 6000, 3);

  it("reaches a near target more often than a far stop, about as the distances say", () => {
    const r = race(paths, vars, 0.003, -0.009, "down", 5);
    expect(r.up + r.down + r.neither).toBeCloseTo(1, 12);
    expect(r.up / (r.up + r.down)).toBeGreaterThan(0.65);
    expect(r.up / (r.up + r.down)).toBeLessThan(0.85);
  });

  it("is even when both are the same distance", () => {
    const r = race(paths, vars, 0.004, -0.004, "down", 5);
    expect(Math.abs(r.up - r.down)).toBeLessThan(0.05);
  });

  it("counts a step that touches both as the stop", () => {
    const tight = race(paths, vars, 1e-6, -1e-6, "down", 5);
    expect(tight.down).toBeGreaterThan(0.9);
    expect(race(paths, vars, 1e-6, -1e-6, "up", 5).up).toBeGreaterThan(0.9);
  });
});

describe("grid for other bar sizes", () => {
  it("returns the tested grid for its own step", () => {
    expect(grid("india")).toBe(GRID.india);
    expect(grid("crypto", 30)).toBe(GRID.crypto);
  });
  it("keeps missing minutes, block length and kept days in clock time", () => {
    expect(grid("india", 15)).toMatchObject({ step: 15, slots: 25, full: 24, block: 2, keep: 40 });
    expect(grid("india", 30)).toMatchObject({ step: 30, slots: 13, full: 12, block: 1 });
    expect(grid("india", 1)).toMatchObject({ step: 1, slots: 375, full: 350, block: 30 });
    expect(grid("crypto", 240)).toMatchObject({ step: 240, slots: 6, full: 5, block: 1, keep: 19 });
  });
  it("places a bar in the slot of the chosen size", () => {
    const at = Date.parse("2026-12-24T10:20:00+05:30");
    expect(place(at, "india", grid("india", 15)).slot).toBe(4);
    expect(place(at, "india").slot).toBe(13);
  });
});
