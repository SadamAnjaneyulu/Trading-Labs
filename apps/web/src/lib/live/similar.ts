/** "Days like this one": which check of the session it is, today's numbers at it, and the shape of the answer. Pure. */
import type { SessionBar } from "./sessionBars";

export const UNITS = [["pct", "Percent"], ["points", "Points"], ["usual", "Usual day size"]] as const;
export const MATCHES = [["since_open", "Gap and move since open"], ["last15", "Last 15 minutes only"], ["from_prev", "Move since yesterday"]] as const;
export type Unit = (typeof UNITS)[number][0];
export type Match = (typeof MATCHES)[number][0];

/** 09:15, then every 15 minutes to 15:15. */
export const MARKS = 25;
export const markTime = (mark: number) => {
  const m = 9 * 60 + 15 + 15 * mark;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Days of NIFTY kept unseen for the final exam (docs/SIMILAR_DAYS.md). */
export const HELD_FROM = "2024-11-18", HELD_TO = "2025-07-09";

export type Spread = { median: number | null; p10: number | null; p25: number | null; p75: number | null; p90: number | null };
export type Horizon = Spread & {
  key: "next15" | "hour" | "close"; label: string; until: string; n: number; up: number; down: number;
  interval: [number, number] | null; base_up: number; base_n: number; verdict: "too_few" | "usual" | "more_up" | "more_down";
  base: Spread; halves: { first: string; last: string; n: number; up: number; base_up: number | null }[];
};
/** The same case matched one way, for showing percent and points side by side. */
export type Summary = { unit: Unit; used: Similar["used"]; n: number; horizons: Pick<Horizon, "key" | "n" | "up" | "base_up" | "verdict">[] };
export type Similar = {
  both: Summary[];
  mark: number; time: string; unit: Unit; match: Match; prev_close: number; price: number; usual_range_pct: number;
  today: { gap: number; move: number | null }; used: { gap: [number, number] | null; move: [number, number] | null };
  history: { first: string; last: string; days: number }; stored_to: string; n: number; few: number; horizons: Horizon[];
  reach: { up: number | null; down: number | null; base_up: number; base_down: number };
  yesterday: { n: number; touched: number; base: number };
  path: { times: string[]; p25: number[]; median: number[]; p75: number[]; base: number[] };
  recent: { date: string; gap: number; since_open: number; rest: number }[];
};

/** What is asked: `gap` and `move` in points, `move` measured the way `match` says. */
export type Case = { mark: number; gap: number; move: number; prev?: number };
export type Today = { mark: number; prev: number; open: number; price: number; before: number };

const IST = 330 * 60_000;
const day = (at: number) => new Date(at + IST).toISOString().slice(0, 10);
const minuteOfSession = (at: number) => Math.floor(((at + IST) % 86_400_000) / 60_000) - (9 * 60 + 15);

/**
 * The latest check today's bars have reached. `minutes` are one minute bars of the session on screen, `earlier` are
 * past bars holding the previous session. Nothing is returned unless the session is today's, starts at 09:15 and the
 * session before it is stored to its end: an older session is never shown as today.
 */
export function todayCheck(minutes: SessionBar[], earlier: SessionBar[], now: number): Today | null {
  const first = minutes[0];
  if (!first || day(first.at) !== day(now) || minuteOfSession(first.at) !== 0) return null;
  const before = earlier.filter((b) => day(b.at) < day(first.at)).at(-1);
  if (!before || minuteOfSession(before.at) < 15 * 60 + 25 - (9 * 60 + 15)) return null;
  const done = minuteOfSession(minutes[minutes.length - 1].at) + 1;          // minutes finished so far
  const mark = Math.min(MARKS - 1, Math.max(0, Math.floor(done / 15)));
  const priceAt = (k: number) => (k === 0 ? first.open : minutes.filter((b) => minuteOfSession(b.at) < 15 * k).at(-1)!.close);
  return { mark, prev: before.close, open: first.open, price: priceAt(mark), before: priceAt(Math.max(0, mark - 1)) };
}

/** Today's numbers as the question the server is asked. */
export function caseOf(t: Today, match: Match): Case {
  const move = t.mark === 0 ? 0 : t.price - (match === "since_open" ? t.open : match === "from_prev" ? t.prev : t.before);
  const round = (x: number) => Math.round(x * 100) / 100;
  return { mark: t.mark, gap: round(t.open - t.prev), move: round(move), prev: t.prev };
}

export type Ranges = { gap?: [number, number]; move?: [number, number] };

export function similarUrl(c: Case, unit: Unit, match: Match, ranges: Ranges = {}) {
  const q = new URLSearchParams({ mark: String(c.mark), unit, match, gap: String(c.gap), move: String(c.move) });
  if (c.prev) q.set("prev", String(c.prev));
  if (ranges.gap) { q.set("gap_lo", String(ranges.gap[0])); q.set("gap_hi", String(ranges.gap[1])); }
  if (ranges.move) { q.set("move_lo", String(ranges.move[0])); q.set("move_hi", String(ranges.move[1])); }
  return `/api/markets/similar?${q}`;
}
