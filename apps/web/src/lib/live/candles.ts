import { minute } from "./session";
import type { SessionBar } from "./sessionBars";

/** The timeframes a chart offers, in minutes. */
export const TIMEFRAMES = [1, 3, 5, 15, 30, 60] as const;
export const tfName = (m: number) => (m < 60 ? `${m} min` : `${m / 60} hour`);

/** A drawn bar. `slot` is its place on the axis, counted in bars of the chosen timeframe. */
export type Candle = SessionBar & { slot: number };

/** One session's bars joined into bars of `tf` minutes, counted from its first bar. For drawing only. */
export function joinBars(bars: SessionBar[], tf: number): Candle[] {
  const out: Candle[] = [];
  for (const b of bars) {
    const slot = Math.floor((b.at - bars[0].at) / (tf * minute));
    const last = out.at(-1);
    if (last?.slot === slot) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else out.push({ ...b, at: bars[0].at + slot * tf * minute, slot });
  }
  return out;
}

/** Several sessions side by side with no night between them. */
export function joinSessions(bars: SessionBar[], tf: number, dayOf: (at: number) => string): Candle[] {
  const days = new Map<string, SessionBar[]>();
  for (const b of bars) days.set(dayOf(b.at), [...(days.get(dayOf(b.at)) ?? []), b]);
  return [...days.values()].flatMap((d) => joinBars(d, tf)).map((c, slot) => ({ ...c, slot }));
}
