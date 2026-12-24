import { describe, expect, it } from "vitest";
import { caseOf, markTime, similarUrl, todayCheck } from "@/lib/live/similar";

const at = (day: string, time: string) => Date.parse(`${day}T${time}:00+05:30`);
const bar = (day: string, time: string, open: number, close = open) => ({ at: at(day, time), open, high: Math.max(open, close), low: Math.min(open, close), close });
/** One minute bars from 09:15, the close of each rising by one from the open. */
const session = (day: string, open: number, count: number) => Array.from({ length: count }, (_, i) => ({
  at: at(day, "09:15") + i * 60_000, open: open + i, high: open + i + 1, low: open + i, close: open + i + 1,
}));
const yesterday = [bar("2026-12-23", "15:20", 24990), bar("2026-12-23", "15:25", 24995, 25000)];

describe("the check today has reached", () => {
  const now = at("2026-12-24", "09:50");

  it("takes the price at the last full quarter hour, not the newest one", () => {
    const t = todayCheck(session("2026-12-24", 25065, 34), yesterday, now)!;      // bars to 09:48
    expect(t).toEqual({ mark: 2, prev: 25000, open: 25065, price: 25095, before: 25080 });
    expect(markTime(t.mark)).toBe("09:45");
    expect(caseOf(t, "since_open")).toEqual({ mark: 2, gap: 65, move: 30, prev: 25000 });
    expect(caseOf(t, "from_prev").move).toBe(95);
    expect(caseOf(t, "last15").move).toBe(15);
  });

  it("is the gap alone until 09:30, and stops at 15:15", () => {
    const early = todayCheck(session("2026-12-24", 25065, 3), yesterday, now)!;
    expect(caseOf(early, "since_open")).toEqual({ mark: 0, gap: 65, move: 0, prev: 25000 });
    expect(todayCheck(session("2026-12-24", 25065, 375), yesterday, now)!.mark).toBe(24);
  });

  it("never passes an old or a broken session off as today", () => {
    expect(todayCheck(session("2026-12-23", 25065, 30), yesterday, now)).toBeNull();                 // the last session, on a holiday
    expect(todayCheck(session("2026-12-24", 25065, 30).slice(2), yesterday, now)).toBeNull();       // the open is missing
    expect(todayCheck(session("2026-12-24", 25065, 30), [bar("2026-12-23", "14:00", 25000)], now)).toBeNull(); // yesterday cut short
    expect(todayCheck([], yesterday, now)).toBeNull();
  });
});

it("sends ranges only when both ends were given", () => {
  const url = new URL(similarUrl({ mark: 1, gap: 65, move: -20 }, "points", "since_open", { gap: [60, 70] }), "http://x");
  expect(Object.fromEntries(url.searchParams)).toEqual({ mark: "1", unit: "points", match: "since_open", gap: "65", move: "-20", gap_lo: "60", gap_hi: "70" });
});
