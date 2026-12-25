import { describe, expect, it } from "vitest";
import { random } from "@/lib/live/intraday";
import { runCheck, type CheckSession } from "@/lib/live/mcCheck";

function sessions(n: number): CheckSession[] {
  const next = random(3), out: CheckSession[] = [];
  let price = 20_000, at = Date.parse("2024-01-01T09:15:00+05:30");
  for (let d = 0; d < n; d++) {
    const bars: [number, number, number][] = [];
    for (let k = 0; k < 75; k++) {
      const open = price;
      price *= Math.exp((next() - 0.5) * 0.002);
      bars.push([at + 5 * 60_000 * k, open, price]);
    }
    out.push({ day: new Date(at).toISOString().slice(0, 10), bars });
    at += 86_400_000;
  }
  return out;
}

describe("the check runner", () => {
  const input = { step: 5, past_sessions: 36, sessions: sessions(40), asks: [
    { t: 38, m: 45, var: 4e-5, touch: [[12, 0.001, 0], [12, 0.004, 0], [12, 0.001, 1]] as [number, number, number][],
      race: [[0.002, -0.004, 0], [0.004, -0.002, 0], [0.004, -0.002, 1]] as [number, number, number][] },
    { t: 5, m: 5, var: 4e-5, touch: [], race: [] },
  ] };
  const [first, few] = runCheck(input);

  it("gives odds that fall as the level moves away", () => {
    if ("skip" in first) throw new Error(first.skip);
    expect(first.touch[0]).toBeGreaterThan(first.touch[1]);
    expect(first.touch.every((p) => p >= 0 && p <= 1)).toBe(true);
    // A near target with a far stop comes first more often than the other way round.
    expect(first.race[0]).toBeGreaterThan(first.race[1]);
    expect(first.race[2]).toBeGreaterThan(first.race[1]);
    expect(first.bands[0]).toBeLessThan(first.bands[3]);
  });

  it("skips a day with too few past sessions, as the panel would", () => {
    expect(few).toEqual({ skip: "fewer than 10 full past sessions" });
  });
});
