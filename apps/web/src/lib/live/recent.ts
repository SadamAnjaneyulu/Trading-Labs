import { breezeLive } from "@/lib/brokers/store";
import { minuteBars, type BreezeLogin, type SessionBar } from "./sessionBars";
import { indices, stocks } from "./session";

/*
 * The stored history grows only when a download is run, so on its own a live page would forecast from days ago.
 * These are ICICI's latest finished sessions, sent to the engine for one answer and never stored.
 */
const WEEKDAYS = 12;
const DAY_MS = 86_400_000, IST = 330 * 60_000;
const kept = new Map<string, SessionBar[]>();

/** ICICI's code for an instrument as the stored data names it. */
export const breezeCode = (symbol: string): string | undefined =>
  indices.find((i) => i[2] === symbol)?.[0] ?? stocks.find((s) => s[2] === symbol)?.[0];

/** The weekdays whose session has closed, newest first. */
function finishedDays(now: number): string[] {
  const days: string[] = [];
  const local = new Date(now + IST), closed = local.getUTCHours() * 60 + local.getUTCMinutes() >= 15 * 60 + 30;
  for (let back = closed ? 0 : 1; days.length < WEEKDAYS; back++) {
    const day = new Date(now + IST - back * DAY_MS);
    if (day.getUTCDay() % 6) days.push(day.toISOString().slice(0, 10));
  }
  return days;
}

async function sessions(userId: string, login: BreezeLogin, code: string, now: number): Promise<SessionBar[]> {
  const days = finishedDays(now), key = `${userId}:${code}:${days[0]}`;
  const held = kept.get(key);
  if (held) return held;
  // Two sessions are 750 candles, under the 1,000 one call returns.
  const calls: [string, string][] = [];
  for (let i = 0; i < days.length; i += 2) calls.push([days[i + 1] ?? days[i], days[i]]);
  const instrument = { venue: "india", product: "cash", symbol: code } as const;
  const rows = (await Promise.all(calls.map(([from, to]) => minuteBars(instrument, login, from, to, now)))).flat()
    .sort((a, b) => a.at - b.at);
  // Only a read that reaches the close of the newest day is kept: ICICI may still be adding its last minutes.
  const last = rows.at(-1);
  if (last && last.at >= Date.parse(`${days[0]}T15:29:00+05:30`)) kept.set(key, rows);
  return rows;
}

/** Recent finished sessions of one India instrument, or nothing when ICICI cannot give them all. */
export async function recentSessions(userId: string, code: string | undefined, now = Date.now()): Promise<SessionBar[] | undefined> {
  if (!code) return undefined;
  try {
    const login = await breezeLive(userId);
    if (!login) return undefined;
    const rows = await sessions(userId, login, code, now);
    return rows.length ? rows : undefined;
  } catch {
    return undefined;                      // the stored days are used, and the page says how old they are
  }
}

/** What an index forecast needs: the index and India VIX, both or neither. The engine reads the index as `nifty`. */
export async function indexRecent(userId: string, code: string): Promise<{ nifty: SessionBar[]; vix: SessionBar[] } | undefined> {
  const [nifty, vix] = await Promise.all([recentSessions(userId, code), recentSessions(userId, "INDVIX")]);
  return nifty && vix ? { nifty, vix } : undefined;
}

export const niftyRecent = (userId: string) => indexRecent(userId, "NIFTY");

/** The same for a tab that reads one series: India only, and nothing for other markets. */
export async function withRecent(userId: string, { market, symbol }: { market: string; symbol: string }): Promise<{ recent?: SessionBar[] }> {
  return market === "nse" || market === "bse" ? { recent: await recentSessions(userId, breezeCode(symbol)) } : {};
}
