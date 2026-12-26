import { nearExpiries } from "./view";
import type { Chain, Closes, Level, Quote, Right, Slice } from "./types";

/** Coins with options on Deribit: BTC and ETH settle in the coin, SOL and XRP in USDC. DOGE has none. */
export const OPTION_COINS = ["BTC", "ETH", "SOL", "XRP"] as const;
export type OptionCoin = (typeof OPTION_COINS)[number];
/** BTC and ETH options are quoted in the coin; these are turned into US dollars at the index price. */
export const INVERSE: readonly OptionCoin[] = ["BTC", "ETH"];
export const OPTIONS_POLL_MS = 15_000;
export type OptionsSnapshot = {
  chain: Chain;
  closes: Closes | null;
  expiry: string;
  expiries: string[];
  price: number;
  books: number;
};
export type OptionContract = { symbol: string; base: string; expiry: string; strike: number; right: Right };
export type TickerQuote = OptionContract & { bid?: number; ask?: number; ltp?: number; volume?: number; oi?: number };

const positive = (v: unknown) => { const n = Number(v); return v !== null && Number.isFinite(n) && n > 0 ? n : undefined; };
const size = (v: unknown) => {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "BTC-25DEC26-90000-C" or "XRP_USDC-25DEC26-2d5-P" (2d5 is a strike of 2.5). Deribit options expire at 08:00 UTC. */
export function parseSymbol(symbol: string): OptionContract | null {
  const m = /^([A-Z]+)(?:_USDC)?-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:d\d+)?)-(C|P)$/.exec(symbol);
  const month = m ? MONTHS.indexOf(m[3]) : -1;
  const strike = m && positive(m[5].replace("d", "."));
  if (!m || month < 0 || !strike) return null;
  const expiry = `20${m[4]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}T08:00:00Z`;
  if (!isOptionExpiry(expiry)) return null;
  return { symbol, base: m[1], expiry, strike, right: m[6] as Right };
}

export function isOptionExpiry(expiry: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}T08:00:00Z$/.test(expiry)) return false;
  const at = Date.parse(expiry);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === expiry.slice(0, 10);
}

/** Deribit's book summary of one coin's options. `usd` is the factor that turns a quote into US dollars. */
export function readSummary(rows: unknown, base: OptionCoin, usd: number, now = Date.now()): TickerQuote[] {
  if (!Array.isArray(rows)) throw new Error("Deribit sent no option quotes.");
  const price = (v: unknown) => { const n = positive(v); return n === undefined ? undefined : n * usd; };
  return rows.flatMap((r: Record<string, unknown>) => {
    if (typeof r?.instrument_name !== "string") return [];
    const c = parseSymbol(r.instrument_name);
    if (!c || c.base !== base || Date.parse(c.expiry) <= now) return [];
    return [{ ...c, bid: price(r.bid_price), ask: price(r.ask_price), ltp: price(r.last), volume: size(r.volume), oi: size(r.open_interest) }];
  });
}

/** Both sides paired level by level; a missing level counts as no size. */
export function readDepth(book: { bids?: unknown[][]; asks?: unknown[][] }, usd = 1): Level[] {
  const side = (rows: unknown[][] | undefined) =>
    (rows ?? []).map((r) => [Number(r[0]) * usd, Number(r[1])]).filter(([p, q]) => p > 0 && q > 0);
  const bids = side(book.bids).sort((a, b) => b[0] - a[0]).slice(0, 5);
  const asks = side(book.asks).sort((a, b) => a[0] - b[0]).slice(0, 5);
  return Array.from({ length: Math.max(bids.length, asks.length) }, (_, i) =>
    [bids[i]?.[0] ?? 0, bids[i]?.[1] ?? 0, asks[i]?.[0] ?? 0, asks[i]?.[1] ?? 0] as Level);
}

/** The strikes of one expiry nearest to the index price. */
export function nearest(quotes: TickerQuote[], expiry: string, price: number, count: number): TickerQuote[] {
  const rows = quotes.filter((q) => q.expiry === expiry);
  const strikes = [...new Set(rows.map((q) => q.strike))].sort((a, b) => a - b);
  let at = strikes.findIndex((k) => k >= price);
  if (at < 0) at = strikes.length - 1;
  const kept = new Set(strikes.slice(Math.max(0, at - count), at + count + 1));
  return rows.filter((q) => kept.has(q.strike));
}

/** The chosen expiry with books where they were read, then the expiries after it from the ticker. */
/** Up to six near expiries for the surface: the chosen one, and others spread evenly across the near ones. */
export function surfaceExpiries(all: string[], chosen: string, count = 6, now = Date.now()): string[] {
  const near = nearExpiries(all, 2, now);
  const expiries = near.includes(chosen) || !all.includes(chosen) ? near : [...near, chosen];
  if (expiries.length <= count) return expiries;
  const at = expiries.indexOf(chosen), spread = (n: number) => Array.from({ length: n }, (_, k) => Math.round((k * (expiries.length - 1)) / (n - 1)));
  const even = spread(count);
  return [...new Set(even.includes(at) ? even : [at, ...spread(count - 1)])].sort((a, b) => a - b).map((i) => expiries[i]);
}

export function buildSlices(quotes: TickerQuote[], expiries: string[], books: Map<string, Level[]>, price: number): Slice[] {
  return expiries.map((expiry) => ({
    expiry,
    // Strikes within 30% of the index: further out there is seldom a two sided quote.
    quotes: quotes.filter((q) => q.expiry === expiry && Math.abs(q.strike / price - 1) <= 0.3).map((q) => {
      const out: Quote = { strike: q.strike, right: q.right, bid: q.bid, ask: q.ask, ltp: q.ltp, volume: q.volume, oi: q.oi };
      const depth = books.get(q.symbol);
      if (depth?.length) {
        out.depth = depth;
        out.bid = positive(depth[0][0]);
        out.ask = positive(depth[0][2]);
        out.bid_size = depth[0][1];
        out.ask_size = depth[0][3];
      }
      return out;
    }),
  })).filter((s) => s.quotes.length);
}

/** Completed UTC days from Coinbase's daily candles, [time, low, high, open, close, volume], any order. */
export function readCandles(rows: unknown[][], now = Date.now()): Closes {
  const byDay = new Map(rows.filter((r) => (Number(r[0]) + 86_400) * 1000 <= now && Number(r[4]) > 0).map((r) => [Number(r[0]), r]));
  const done = [...byDay.values()].sort((a, b) => Number(a[0]) - Number(b[0]));
  const day = (r: unknown[] | undefined) => (r ? new Date(Number(r[0]) * 1000).toISOString().slice(0, 10) : "");
  return { closes: done.map((r) => Number(r[4])), first: day(done[0]), last: day(done.at(-1)), source: "Coinbase daily bars" };
}
