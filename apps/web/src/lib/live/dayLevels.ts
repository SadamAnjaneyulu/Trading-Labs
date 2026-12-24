import type { Profile } from "./session";

/** Upper and lower prices for the whole day, worked out from the open. They do not move afterwards. */
export type DayLevels = { high: number; low: number; sessions: number; coverage: number | null };

/** From past days: how far price went above and below its open. `points[0]` is the profile at the open. */
export function dayLevels(open: number, profile: Profile): DayLevels | null {
  const start = profile.points[0];
  if (!start || !(open > 0)) return null;
  return { high: open * (1 + start.high), low: open * (1 + start.low), sessions: profile.sessions, coverage: start.coverage };
}

const money = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: n < 100 ? 2 : 0 });
const percent = (x: number) => `${(100 * Math.abs(x)).toFixed(2)}%`;
const WAY: Record<string, string> = {
  "Trending up": "moving mostly upward", "Trending down": "moving mostly downward",
  "Range-like": "going back and forth", Mixed: "not clearly going either way", Opening: "still in its first 15 minutes",
  "No movement": "not moving",
};

/**
 * What is happening, in plain words. It states where price is and what it has been doing.
 * It never says what will happen next.
 */
export function liveLine({ price, open, regime, high, low, past }: {
  price: number; open: number; regime: string; high?: number; low?: number;
  /** The session is over, so it is told in the past. */ past?: boolean;
}): string {
  const move = price / open - 1;
  const first = Math.abs(move) < 0.00005 ? "Level with the open" : `${move > 0 ? "Up" : "Down"} ${percent(move)} ${past ? "from open to close" : "since the open"}`;
  const way = WAY[regime];
  const second = way ? (past ? `. In the last 30 minutes it was ${way.replace(/^still /, "")}` : `. Right now it is ${way}`) : "";
  if (high == null || low == null) return `${first}${second}.`;
  const is = past ? "It ended" : "It is";
  const third = price > high ? `${is} above today's upper level of ${money(high)}`
    : price < low ? `${is} below today's lower level of ${money(low)}`
      : high - price <= price - low ? `${is} inside today's levels, ${percent(high / price - 1)} under the upper one at ${money(high)}`
        : `${is} inside today's levels, ${percent(1 - low / price)} over the lower one at ${money(low)}`;
  return `${first}${second}. ${third}.`;
}
