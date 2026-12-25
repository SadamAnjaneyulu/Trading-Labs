import { expect, it } from "vitest";
import { afterMove, firstShown, garchHeadline, monthTicks, shareAbove, type GarchView } from "@/lib/live/garch";

const fit = { omega: 0.05, alpha: 0.1, beta: 0.85, persistence: 0.95, long_run: 1, half_life: 13.5 };

it("follows the worked example: a 4% fall on a calm 1% day lifts the forecast to about 1.58%, then it fades", () => {
  const path = afterMove({ fit, next: 1, mean: 0 }, -4, 80);
  expect(path[0]).toBe(1);
  expect(path[1]).toBeCloseTo(1.58, 2);
  // Half of the extra variance is gone after about 13.5 sessions.
  expect((path[1 + 13] ** 2 - 1) / (path[1] ** 2 - 1)).toBeCloseTo(0.95 ** 13, 6);
  expect(path[79]).toBeCloseTo(1, 1);
});

it("keeps the last months by the calendar and marks where months begin", () => {
  const dates = ["2026-08-31", "2026-09-22", "2026-09-23", "2026-10-01", "2026-12-22"];
  expect(firstShown(dates, 3)).toBe(2);
  expect(firstShown(dates, 0)).toBe(0);
  expect(monthTicks(dates).map((t) => [t.k, t.text])).toEqual([[1, "Sep"], [3, "Oct"], [4, "Dec"]]);
});

it("says calm or high against the instrument's own average", () => {
  const v = { next: 1.5, flat: 1, ahead: Array(60).fill(1.2) } as unknown as GarchView;
  expect(garchHeadline(v)).toContain("Volatility is high");
  expect(garchHeadline(v)).toContain("expected to fade");
  expect(garchHeadline({ ...v, next: 0.8 })).toContain("calm for this instrument and is expected to rise");
  expect(garchHeadline({ ...v, har: 1.3 })).toContain("±1.30% by HAR, ±1.50% by GARCH");
  expect(garchHeadline(v)).toContain("For sizing risk, not direction.");
});

it("reads the share of paths above a price from the quantiles", () => {
  const q = Array.from({ length: 101 }, (_, k) => 100 + k);
  expect(shareAbove(q, 150)).toBeCloseTo(0.5, 6);
  expect(shareAbove(q, 175.5)).toBeCloseTo(0.245, 6);
  expect([shareAbove(q, 90), shareAbove(q, 300)]).toEqual([1, 0]);
});
