import type { AnalyzedSlice } from "./types";
import { curveTrust, mispricings } from "./view";

/** Standard normal distribution up to z (Abramowitz and Stegun 26.2.17, error below 1e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

/** Chance that a price now at `price` finishes above `level`, when its log move has standard deviation `sigma`. */
export const endAbove = (price: number, level: number, sigma: number) =>
  sigma > 0 ? normalCdf((Math.log(price / level) - sigma * sigma / 2) / sigma) : price > level ? 1 : 0;

/**
 * Chance that a price now at `price` touches `level` at least once on the way to `forward`, its expected value at the
 * end. The path's drift is carried through, so a level at the forward is not counted as already touched.
 */
export function touchChance(price: number, level: number, sigma: number, forward = price): number {
  if (level === price) return 1;
  if (!(sigma > 0)) return 0;
  const side = level > price ? 1 : -1;
  const a = side * Math.log(level / price), drift = side * (Math.log(forward / price) - sigma * sigma / 2);
  return Math.min(1, normalCdf((drift - a) / sigma) + Math.exp((2 * drift * a) / (sigma * sigma)) * normalCdf((-a - drift) / sigma));
}

/** The log move so far, and what share of a usual one day move it is. */
export function movedToday(price: number, close: number, usual: number) {
  const move = Math.log(price / close);
  return { move, used: Math.abs(move) / usual };
}

/** One day's standard deviation from an option volatility: the time to expiry spread evenly over the trading days left. */
export const dayMove = (iv: number, T: number, daysLeft: number | null | undefined, yearDays: number) =>
  iv * Math.sqrt(daysLeft == null ? Math.min(T, 1 / yearDays) : T / Math.max(daysLeft, 1));

const whole = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: v >= 100 ? 0 : 2 });

/** The option chain in one sentence. */
export function chainLine(slice: AnalyzedSlice): string {
  if (!curveTrust(slice).ok) return "No clean read on option prices right now, so ignore price gaps.";
  const { beyond } = mispricings(slice);
  if (!beyond.length) return "Every strike is priced in line with its neighbours right now: nothing stands out.";
  const top = beyond[0], gap = top.fair!.mispricing!;
  return `${beyond.length} ${beyond.length === 1 ? "strike stands" : "strikes stand"} out. Biggest: the ${whole(top.strike)} ${top.otm === "C" ? "call" : "put"}, ` +
    `${Math.abs(gap).toFixed(2)} ${gap > 0 ? "above" : "below"} the line through its neighbours. Trading this gap has not been tested.`;
}

/** What the volatility prices say, in one or two sentences. `sigma` is one day's standard deviation. */
export function volLine(slice: AnalyzedSlice, sigma: number): string {
  const skew = slice.skew?.skew;
  const side = skew == null || Math.abs(skew) < 0.02 ? ""
    : skew > 0 ? " Puts cost more than calls: the market pays more to insure against a fall than a rise."
    : " Calls cost more than puts: the market pays more for a rise than for cover against a fall.";
  return `Options price a usual one day move of about ±${whole(slice.forward * sigma)} points (±${(100 * sigma).toFixed(2)}%).${side} That is a price, not a forecast.`;
}
