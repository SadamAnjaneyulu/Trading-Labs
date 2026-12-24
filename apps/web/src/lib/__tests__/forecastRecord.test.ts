import { beforeEach, describe, expect, it, vi } from "vitest";

const createMany = vi.fn(), findMany = vi.fn(), update = vi.fn(), dayBars = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { forecastRecord: { createMany: (a: unknown) => createMany(a), findMany: (a: unknown) => findMany(a), update: (a: unknown) => update(a) } } }));
vi.mock("@/lib/live/sessionBars", () => ({ SessionBarsError: class extends Error {}, dayBars: (...a: unknown[]) => dayBars(...a) }));

import { istAt, outcomeOf, save, settle, type Shown } from "../live/record";

const next: Shown = {
  kind: "next15",
  data: {
    date: "2026-12-23", as_at: "10:00", until: "10:15", final: false, price: 24000, data_to: "2026-12-22", stale: false,
    fitted_to: "2024-11-14", counted_from: "2020-01-01", sd: 0.001, sd_points: 24, against_usual: 1,
    up: { chance: 0.54, usually: 0.5, days: 100, high: { share: 0.55, of: 10 }, low: { share: 0.45, of: 10 } },
    ranges: [], made: { engine: "abc", inputs: "f00" },
  } as never,
};
const minute = (clock: string, close: number, day = "2026-12-23") => ({ at: istAt(day, clock), open: close - 1, high: close + 2, low: close - 3, close });
const bars = [minute("09:15", 23990), ...Array.from({ length: 15 }, (_, i) => minute(`10:${String(i).padStart(2, "0")}`, 24001 + i))];
const waiting = { id: "r1", day: "2026-12-23", asAt: "10:00", horizonEnd: "10:15", price: 24000, sdPoints: 24, upChance: 0.54 };

beforeEach(() => { createMany.mockReset(); findMany.mockReset(); update.mockReset(); dayBars.mockReset(); });

describe("saving a shown forecast", () => {
  it("keeps what was shown while its time is not up, and lets the first save stand", async () => {
    await save("u1", next, "2024-11-18", istAt("2026-12-23", "10:01"));
    expect(createMany).toHaveBeenCalledWith({
      skipDuplicates: true,
      data: [expect.objectContaining({ userId: "u1", kind: "next15", day: "2026-12-23", asAt: "10:00", horizonEnd: "10:15", price: 24000, sdPoints: 24, upChance: 0.54, engine: "abc", inputs: "f00", frozenBefore: "2024-11-18" })],
    });
  });
  it("does not save once the time is up, or for another day", async () => {
    await save("u1", next, "2024-11-18", istAt("2026-12-23", "10:15"));
    await save("u1", next, "2024-11-18", istAt("2026-12-24", "09:00"));
    expect(createMany).not.toHaveBeenCalled();
  });
});

describe("what happened", () => {
  it("reads only the bars inside the forecast's time", () => {
    const out = outcomeOf(waiting, [...bars, minute("10:15", 30000)], istAt("2026-12-23", "10:20"));
    expect(out).toMatchObject({ dayOpen: 23989, outClose: 24015, outHigh: 24017, outLow: 23998 });
    expect(out!.moveSd).toBeCloseTo(15 / 24);
    expect(out!.brier).toBeCloseTo((1 - 0.54) ** 2);
  });
  it("waits when the bars stop short", () => {
    expect(outcomeOf(waiting, bars.slice(0, 8), istAt("2026-12-23", "10:20"))).toBeNull();
  });
  it("waits for a late bar while the day runs, and does without it once the market has shut", () => {
    const late = bars.slice(0, -2);                        // ends at 10:12
    expect(outcomeOf(waiting, late, istAt("2026-12-23", "10:16"))).toBeNull();
    expect(outcomeOf(waiting, late, istAt("2026-12-23", "16:05"))).toMatchObject({ outClose: 24013 });
  });
  it("closes a forecast that never gets bars, so it cannot block the others", async () => {
    findMany.mockResolvedValue([waiting]);
    dayBars.mockResolvedValue([]);
    await settle("u1", { appKey: "k", sessionToken: "t" }, istAt("2026-12-31", "10:00"));
    expect(update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { outcomeAt: new Date(istAt("2026-12-31", "10:00")) } });
  });
  it("fills due forecasts and leaves the rest", async () => {
    findMany.mockResolvedValue([waiting, { ...waiting, id: "r2", horizonEnd: "15:30" }]);
    dayBars.mockResolvedValue(bars);
    expect(await settle("u1", { appKey: "k", sessionToken: "t" }, istAt("2026-12-23", "10:20"))).toBeNull();
    expect(dayBars).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toMatchObject({ where: { id: "r1" }, data: { outClose: 24015 } });
  });
  it("says why it is waiting without an ICICI login", async () => {
    findMany.mockResolvedValue([waiting]);
    expect(await settle("u1", undefined, istAt("2026-12-23", "10:20"))).toMatch(/Log in to ICICI/);
    expect(dayBars).not.toHaveBeenCalled();
  });
});
