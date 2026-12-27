import { barStart, group, offsetMs, withPrice, type ChartVenue } from "./candles";
import { withVolume } from "./indicators";
import { minute } from "./session";
import type { SessionBar } from "./sessionBars";

/** Regular hours of an exchange session as "HH:MM" clock times, or null for crypto's all day session. */
export const HOURS: Record<ChartVenue, [string, string] | null> = { india: ["09:15", "15:30"], us: ["09:30", "16:00"], crypto: null };

export const dayOf = (at: number, venue: ChartVenue) => new Date(at + offsetMs(at, venue)).toISOString().slice(0, 10);

/**
 * The bars a chart of `tf` minutes draws. Older bars come from `history`, the session being read from the one minute
 * `today` bars, and the newest price from the stream. `fine` holds the finest bars, for VWAP and the volume profile.
 */
export function assemble({ venue, tf, today, history, tail, futureToday, futureBefore, streamed, now, late = 0, stored = false }: {
  venue: ChartVenue; tf: number; today: SessionBar[]; history: SessionBar[]; tail?: SessionBar[];
  /** The bars of the future that lends an index its volume. */ futureToday?: SessionBar[]; futureBefore?: SessionBar[];
  streamed?: { price: number; at: number }; now: number; late?: number; stored?: boolean;
}) {
  const older = futureBefore ? withVolume(history, futureBefore) : history;
  const current = futureToday ? withVolume(today, futureToday) : today;
  let drawn: SessionBar[], fine: SessionBar[];
  if (venue === "crypto" && older.length) {
    const merged = new Map(older.map((b) => [b.at, b]));
    for (const b of tail ?? []) merged.set(b.at, b);
    drawn = [...merged.values()].sort((a, b) => a.at - b.at);
    fine = drawn;
  } else {
    const first = today.length ? dayOf(today[0].at, venue) : "";
    fine = [...older.filter((b) => !first || dayOf(b.at, venue) < first), ...current];
    drawn = group(fine, tf, venue);
  }
  let ticking = false;
  const hours = stored ? null : HOURS[venue];
  // A price that stopped arriving is not live: after a minute the one minute bars are trusted instead.
  if (streamed && now - streamed.at < minute + late && dayOf(streamed.at, venue) === dayOf(now, venue)) {
    const at = new Date(streamed.at + offsetMs(streamed.at, venue)).toISOString().slice(11, 16);
    if (hours && at >= hours[0] && at < hours[1]) { drawn = withPrice(drawn, streamed.price, streamed.at, tf, venue); ticking = true; }
  }
  return { drawn, fine, older, ticking };
}

/** The bars that had closed by `end`, for replay: a longer bar still forming then would show what came later. */
export const closedBy = (bars: SessionBar[], end: number, tf: number, venue: ChartVenue) =>
  bars.filter((b) => barStart(b.at, tf, venue) + tf * minute <= end);
