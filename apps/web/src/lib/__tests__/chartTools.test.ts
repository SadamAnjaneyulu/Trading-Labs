import { afterEach, describe, expect, it, vi } from "vitest";
import { barLeft } from "@/components/live/PriceChart";
import { dayLevels, liveLine } from "../live/dayLevels";
import { atOf, distance, loadDrawings, logicalOf, saveDrawings, type Drawing } from "../live/drawings";
import type { Profile } from "../live/session";

const profile: Profile = { first: "2026-09-21", last: "2026-12-23", sessions: 60, points: [{ low: -0.008, high: 0.01, rv50: 0, coverage: 0.8 }, { low: -0.007, high: 0.009, rv50: 0.001, coverage: 0.8 }] };

describe("today's levels", () => {
  it("are set from the open and the profile at the open, whatever the price does later", () => {
    const set = dayLevels(25000, profile)!;
    expect([set.high, set.low, set.sessions, set.coverage]).toEqual([25250, 24800, 60, 0.8]);
    expect(dayLevels(0, profile)).toBeNull();
    expect(dayLevels(25000, { ...profile, points: [] })).toBeNull();
  });
  it("tells what is happening without saying what comes next", () => {
    const at = { open: 25000, high: 25250, low: 24800 };
    expect(liveLine({ ...at, price: 25100, regime: "Trending up" }))
      .toBe("Up 0.40% since the open. Right now it is moving mostly upward. It is inside today's levels, 0.60% under the upper one at 25,250.");
    expect(liveLine({ ...at, price: 24750, regime: "Range-like" })).toContain("It is below today's lower level of 24,800.");
    expect(liveLine({ ...at, price: 25300, regime: "Mixed", past: true }))
      .toBe("Up 1.20% from open to close. In the last 30 minutes it was not clearly going either way. It ended above today's upper level of 25,250.");
    expect(liveLine({ price: 25000, open: 25000, regime: "Missing bars" })).toBe("Level with the open.");
  });
});

describe("drawings", () => {
  const times = [1000, 2000, 3000, 10_000];                                // a shut market between the last two
  it("keeps a point at its time across gaps and past the newest bar", () => {
    for (const at of [0, 1000, 1500, 3000, 6500, 10_000, 12_000]) expect(atOf(times, logicalOf(times, at, 1000), 1000)).toBe(at);
    expect(logicalOf(times, 6500, 1000)).toBe(2.5);
    expect(logicalOf(times, 12_000, 1000)).toBe(5);
    expect(logicalOf([], 5, 1000)).toBe(0);
  });
  it("measures how near a click is to each shape", () => {
    const at = [{ x: 0, y: 0 }, { x: 100, y: 100 }];
    expect(distance("level", at, { x: 500, y: 3 })).toBe(3);
    expect(distance("trend", at, { x: 50, y: 50 })).toBe(0);
    expect(distance("trend", at, { x: 200, y: 200 })).toBeGreaterThan(100);
    expect(distance("ray", at, { x: 200, y: 200 })).toBe(0);
    expect(distance("box", at, { x: 100, y: 40 })).toBe(0);
    expect(distance("fib", at, { x: 40, y: 50 })).toBe(0);
  });

  afterEach(() => { vi.unstubAllGlobals(); });
  it("saves by instrument and drops anything that is not a drawing", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    const line: Drawing = { id: "a", tool: "level", points: [{ at: 1, price: 2 }] };
    saveDrawings("india:cash:NIFTY", [line]);
    expect(loadDrawings("india:cash:NIFTY")).toEqual([line]);
    expect(loadDrawings("india:cash:CNXBAN")).toEqual([]);
    store.set("tl-draw:x", JSON.stringify([{ id: "b", tool: "cursor", points: [] }, { id: "c", tool: "trend", points: [{ at: 1, price: 2 }] }, null]));
    expect(loadDrawings("x")).toEqual([]);
    saveDrawings("india:cash:NIFTY", []);
    expect(store.has("tl-draw:india:cash:NIFTY")).toBe(false);
  });
});

describe("time left in the bar", () => {
  const ist = (clock: string) => Date.parse(`2026-12-24T${clock}+05:30`);
  it("counts to the end of the bar now forming", () => {
    expect(barLeft(ist("10:07:30"), ist("10:00:00"), 15, "india")).toBe("7:30");
    expect(barLeft(ist("10:15:05"), ist("10:00:00"), 15, "india")).toBe("14:55");   // the new bar has not arrived yet
    expect(barLeft(ist("09:45:00"), ist("09:15:00"), 60, "india")).toBe("30:00");
  });
  it("ends the last bar at the close and is silent otherwise", () => {
    expect(barLeft(ist("15:20:00"), ist("15:15:00"), 60, "india")).toBe("10:00");
    expect(barLeft(ist("15:45:00"), ist("15:15:00"), 60, "india")).toBeNull();
    expect(barLeft(ist("11:00:00"), ist("10:00:00"), 15, "india")).toBeNull();      // stale bars
    expect(barLeft(ist("11:00:00"), ist("09:15:00"), 1440, "india")).toBeNull();
    expect(barLeft(Date.parse("2026-12-24T01:00:00Z"), Date.parse("2026-12-24T00:00:00Z"), 240, "crypto")).toBe("3:00:00");
  });
});
