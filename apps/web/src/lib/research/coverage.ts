import type { OptionExpiry } from "@/lib/engine";

/** Counts and dates are null until the engine has read every year of a series, which a running download delays. */
export type ListedSeries = {
  market: string; symbol: string; timeframe: string; rows: number | null; first: string | null; last: string | null; sessions: number | null; from_year?: number; to_year?: number;
};

/** The market data list as the agent reads it. Pure, unit tested. */

const MAX_LINES = 40;
const FUTURE = /^(.+?)_FUT_(.+)$/;

const line = (s: ListedSeries, lock?: string) =>
  `${s.market}/${s.symbol} ${s.timeframe}: ${s.rows === null ? `${s.from_year} to ${s.to_year}, bars not counted yet` : `${s.rows} bars, ${s.first} to ${s.last}, ${s.sessions} sessions`}${lock ? `, out of sample LOCKED from ${lock}` : ""}`;

/** Every word must appear in the market, symbol or timeframe. */
export function searchSeries(series: ListedSeries[], search?: string): ListedSeries[] {
  const words = (search ?? "").toLowerCase().split(/[\s/,]+/).filter(Boolean);
  if (!words.length) return series;
  const exact = series.filter((s) => words.includes(s.symbol.toLowerCase()) && words.every((w) => [s.market, s.symbol, s.timeframe].some((x) => x.toLowerCase() === w)));
  const rest = series.filter((s) => !exact.includes(s) && words.every((w) => `${s.market}/${s.symbol} ${s.timeframe}`.toLowerCase().includes(w)));
  return [...exact, ...rest];
}

/**
 * A short list is given in full. A long one is grouped, so that a thousand stocks cannot push the indices out
 * of the part a model sees: named series first, one line per futures root, then how to search for the rest.
 */
export function describeCoverage(series: ListedSeries[], locks: Map<string, string>, search?: string): string {
  const lockOf = (s: ListedSeries) => locks.get(`${s.market}/${s.symbol}/${s.timeframe}`);
  if (!series.length) return "The data lake is empty. No market data has been loaded yet.";
  const found = searchSeries(series, search);
  if (!found.length) return `No stored series matches "${search}". The lake holds ${series.length} series in ${[...new Set(series.map((s) => s.market))].join(", ")}. Try a shorter search.`;
  if (found.length <= MAX_LINES) return found.map((s) => line(s, lockOf(s))).join("\n");

  const futures = new Map<string, ListedSeries[]>();
  const single: ListedSeries[] = [];
  for (const s of found) {
    const m = FUTURE.exec(s.symbol);
    if (!m) single.push(s);
    else futures.set(`${s.market}/${m[1]}_FUT_* ${s.timeframe}`, [...(futures.get(`${s.market}/${m[1]}_FUT_* ${s.timeframe}`) ?? []), s]);
  }
  const min = (x: ListedSeries[]) => x.map((s) => s.first ?? String(s.from_year ?? "")).reduce((a, b) => (b < a ? b : a));
  const max = (x: ListedSeries[]) => x.map((s) => s.last ?? String(s.to_year ?? "")).reduce((a, b) => (b > a ? b : a));
  const out = [`${found.length} series${search ? ` match "${search}"` : ""}, grouped. Search for exact names.`];
  for (const [k, x] of futures) out.push(`${k}: ${x.length} contracts, ${min(x)} to ${max(x)}, for example ${x[x.length - 1].symbol}`);
  const markets = new Map<string, ListedSeries[]>();
  for (const s of single) markets.set(`${s.market} ${s.timeframe}`, [...(markets.get(`${s.market} ${s.timeframe}`) ?? []), s]);
  const head = /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX|INDIAVIX|INDIA_?VIX)/i;
  const room = Math.max(5, Math.floor(20 / markets.size));
  for (const [k, x] of markets) {
    if (x.length <= room) out.push(...x.map((s) => line(s, lockOf(s))));
    else {
      const index = x.filter((s) => head.test(s.symbol)).slice(0, room);
      const names = x.filter((s) => !index.includes(s)).map((s) => s.symbol);
      out.push(...index.map((s) => line(s, lockOf(s))));
      if (names.length) out.push(`${k}: ${names.length} more symbols, ${min(x)} to ${max(x)}: ${names.slice(0, 25).join(", ")}${names.length > 25 ? ", and others" : ""}`);
    }
  }
  const locked = found.filter((s) => lockOf(s));
  if (locked.length) out.push(`Out of sample LOCKED: ${locked.slice(0, 20).map((s) => `${s.market}/${s.symbol} ${s.timeframe} from ${lockOf(s)}`).join("; ")}`);
  return out.join("\n");
}

/** One line per underlying. No research tool reads option bars, so the model must not offer to backtest them. */
export function describeOptions(options: OptionExpiry[]): string {
  const by = new Map<string, string[]>();
  for (const o of options) by.set(`${o.market}/${o.underlying}`, [...(by.get(`${o.market}/${o.underlying}`) ?? []), o.expiry]);
  if (!by.size) return "";
  return `Option chains stored (no research tool can backtest them yet): ${[...by].slice(0, 12).map(([k, e]) => `${k} ${e.length} expiries, ${e.reduce((a, b) => (b < a ? b : a))} to ${e.reduce((a, b) => (b > a ? b : a))}`).join("; ")}.`;
}

/** Stored Indian series carry rows outside the exchange session (docs/GROWW_HISTORY.md). */
export const INDIA_HOURS_NOTE =
  "NSE and BSE series hold rows from about 09:00 to 15:59 India time. Pass hours, for example 09:15-15:30 Asia/Kolkata, or the first row of a day is a pre-open row and gap and opening range tests are wrong. Futures are stored per contract; there is no continuous series.";
