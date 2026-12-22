import type { LakeSeries } from "@/lib/engine";

/** The market data list as the agent reads it. Pure, unit tested. */

const MAX_LINES = 40;
const FUTURE = /^(.+?)_FUT_(.+)$/;

const line = (s: LakeSeries, lock?: string) =>
  `${s.market}/${s.symbol} ${s.timeframe}: ${s.rows} bars, ${s.first} to ${s.last}, ${s.sessions} sessions${lock ? `, out of sample LOCKED from ${lock}` : ""}`;

/** Every word must appear in the market, symbol or timeframe. */
export function searchSeries(series: LakeSeries[], search?: string): LakeSeries[] {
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
export function describeCoverage(series: LakeSeries[], locks: Map<string, string>, search?: string): string {
  const lockOf = (s: LakeSeries) => locks.get(`${s.market}/${s.symbol}/${s.timeframe}`);
  if (!series.length) return "The data lake is empty. No market data has been loaded yet.";
  const found = searchSeries(series, search);
  if (!found.length) return `No stored series matches "${search}". The lake holds ${series.length} series in ${[...new Set(series.map((s) => s.market))].join(", ")}. Try a shorter search.`;
  if (found.length <= MAX_LINES) return found.map((s) => line(s, lockOf(s))).join("\n");

  const futures = new Map<string, LakeSeries[]>();
  const single: LakeSeries[] = [];
  for (const s of found) {
    const m = FUTURE.exec(s.symbol);
    if (!m) single.push(s);
    else futures.set(`${s.market}/${m[1]}_FUT_* ${s.timeframe}`, [...(futures.get(`${s.market}/${m[1]}_FUT_* ${s.timeframe}`) ?? []), s]);
  }
  const min = (x: LakeSeries[]) => x.reduce((a, s) => (s.first < a ? s.first : a), x[0].first);
  const max = (x: LakeSeries[]) => x.reduce((a, s) => (s.last > a ? s.last : a), x[0].last);
  const out = [`${found.length} series${search ? ` match "${search}"` : ""}, grouped. Search for exact names.`];
  for (const [k, x] of futures) out.push(`${k}: ${x.length} contracts, ${min(x)} to ${max(x)}, for example ${x[x.length - 1].symbol}`);
  const markets = new Map<string, LakeSeries[]>();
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

/** Stored Indian series carry rows outside the exchange session (docs/GROWW_HISTORY.md). */
export const INDIA_HOURS_NOTE =
  "NSE and BSE series hold rows from about 09:00 to 15:59 India time. Pass hours, for example 09:15-15:30 Asia/Kolkata, or the first row of a day is a pre-open row and gap and opening range tests are wrong. Futures are stored per contract; there is no continuous series.";
