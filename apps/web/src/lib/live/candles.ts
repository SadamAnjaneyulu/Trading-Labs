import { minute } from "./session";
import type { SessionBar } from "./sessionBars";

/** The timeframes a chart offers, in minutes. 1440 is a day and 10080 a week. */
export const TIMEFRAMES = [1, 3, 5, 15, 30, 60, 240, 1440, 10080] as const;
/** Most pages of past Binance bars one history request may read. */
export const MOST_PAGES = 8;
export const tfName = (m: number) => (m < 60 ? `${m} min` : m < 1440 ? `${m / 60} hour` : m < 10080 ? "1 day" : "1 week");
export const tfShort = (m: number) => (m < 60 ? `${m}m` : m < 1440 ? `${m / 60}H` : m < 10080 ? "1D" : "1W");

export type ChartVenue = "india" | "crypto" | "us";
export const ZONES: Record<ChartVenue, string> = { india: "IST", crypto: "UTC", us: "ET" };
const DAY_MS = 86_400_000;
const OPEN_MINUTE: Record<ChartVenue, number> = { india: 9 * 60 + 15, crypto: 0, us: 9 * 60 + 30 };
const NEW_YORK = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });
const offsets = new Map<number, number>();

/** How far the exchange clock is from UTC at `at`. */
export function offsetMs(at: number, venue: ChartVenue): number {
  if (venue === "crypto") return 0;
  if (venue === "india") return 330 * minute;
  const day = Math.floor(at / DAY_MS);
  let found = offsets.get(day);
  if (found == null) {
    const text = NEW_YORK.formatToParts(new Date(day * DAY_MS + DAY_MS / 2)).find((p) => p.type === "timeZoneName")?.value ?? "";
    found = text.includes("04:00") ? -240 * minute : -300 * minute;
    offsets.set(day, found);
  }
  return found;
}

/** The opening time of the `tf` minute bar that holds `at`: counted from the session open, or the day, or the Monday. */
export function barStart(at: number, tf: number, venue: ChartVenue): number {
  const off = offsetMs(at, venue), local = at + off, day = Math.floor(local / DAY_MS);
  if (tf >= 10080) return (day - ((day + 3) % 7)) * DAY_MS - off;      // 1 January 1970 was a Thursday
  if (tf >= 1440) return day * DAY_MS - off;
  const open = day * DAY_MS + OPEN_MINUTE[venue] * minute;
  return open + Math.max(0, Math.floor((local - open) / (tf * minute))) * tf * minute - off;
}

/** Finer bars, oldest first, joined into bars of `tf` minutes. For drawing only. */
export function group(bars: SessionBar[], tf: number, venue: ChartVenue): SessionBar[] {
  const out: SessionBar[] = [];
  for (const b of bars) {
    const at = barStart(b.at, tf, venue), last = out.at(-1);
    if (last?.at === at) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      if (b.volume) last.volume = (last.volume ?? 0) + b.volume;
    } else out.push({ ...b, at });
  }
  return out;
}

/** The newest traded price added to the bar it falls in, or a new bar after the last one. */
export function withPrice(bars: SessionBar[], price: number, at: number, tf: number, venue: ChartVenue): SessionBar[] {
  const start = barStart(at, tf, venue), last = bars.at(-1);
  if (!last || start < last.at) return bars;
  if (start > last.at) return [...bars, { at: start, open: price, high: price, low: price, close: price }];
  return [...bars.slice(0, -1), { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price }];
}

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
      if (b.volume) last.volume = (last.volume ?? 0) + b.volume;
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
