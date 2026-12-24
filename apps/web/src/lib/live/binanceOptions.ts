import { nearExpiries } from "./view";
import type { Chain, Closes, Level, Quote, Right, Slice } from "./types";

export const BINANCE_ASSETS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"] as const;
export type BinanceAsset = (typeof BINANCE_ASSETS)[number];
export const BINANCE_POLL_MS = 15_000;
export type BinanceSnapshot = {
  chain: Chain;
  closes: Closes | null;
  expiry: string;
  expiries: string[];
  price: number;
  books: number;
};
export type BinanceContract = { symbol: string; base: string; expiry: string; strike: number; right: Right };
export type TickerQuote = BinanceContract & { bid?: number; ask?: number; ltp?: number; volume?: number };

const positive = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
const size = (v: unknown) => {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** "BTC-260925-145000-C". Binance options expire at 08:00 UTC. */
export function parseSymbol(symbol: string): BinanceContract | null {
  const m = /^([A-Z0-9]+)-(\d\d)(\d\d)(\d\d)-(\d+(?:\.\d+)?)-(C|P)$/.exec(symbol);
  const strike = m && positive(m[5]);
  if (!m || !strike) return null;
  const expiry = `20${m[2]}-${m[3]}-${m[4]}T08:00:00Z`;
  if (!isBinanceExpiry(expiry)) return null;
  return { symbol, base: m[1], expiry, strike, right: m[6] as Right };
}

export function isBinanceExpiry(expiry: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}T08:00:00Z$/.test(expiry)) return false;
  const at = Date.parse(expiry);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === expiry.slice(0, 10);
}

export function readTicker(rows: unknown, now = Date.now()): TickerQuote[] {
  if (!Array.isArray(rows)) throw new Error("Binance sent no option quotes.");
  return rows.flatMap((r: Record<string, unknown>) => {
    if (typeof r?.symbol !== "string") return [];
    const c = parseSymbol(r.symbol);
    if (!c || Date.parse(c.expiry) <= now) return [];
    return [{ ...c, bid: positive(r.bidPrice), ask: positive(r.askPrice), ltp: positive(r.lastPrice), volume: size(r.volume) }];
  });
}

/** Both sides paired level by level; a missing level counts as no size. */
export function readDepth(book: { bids?: unknown[][]; asks?: unknown[][] }): Level[] {
  const side = (rows: unknown[][] | undefined) =>
    (rows ?? []).map((r) => [Number(r[0]), Number(r[1])]).filter(([p, q]) => p > 0 && q > 0);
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

export function buildSlices(quotes: TickerQuote[], expiries: string[], books: Map<string, Level[]>,
  openInterest: Map<string, number>, price: number): Slice[] {
  return expiries.map((expiry) => ({
    expiry,
    // Strikes within 30% of the index: further out there is seldom a two sided quote.
    quotes: quotes.filter((q) => q.expiry === expiry && Math.abs(q.strike / price - 1) <= 0.3).map((q) => {
      const out: Quote = { strike: q.strike, right: q.right, bid: q.bid, ask: q.ask, ltp: q.ltp, volume: q.volume, oi: openInterest.get(q.symbol) };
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

export function readOpenInterest(rows: unknown): Map<string, number> {
  if (!Array.isArray(rows)) throw new Error("Binance sent no open interest.");
  return new Map(rows.flatMap((r: Record<string, unknown>) => {
    const v = size(r?.sumOpenInterest);
    return typeof r?.symbol !== "string" || v === undefined ? [] : [[r.symbol, v]];
  }));
}

/** Completed UTC days of the spot pair. */
export function readKlines(rows: unknown[][], now = Date.now()): Closes {
  const done = rows.filter((r) => Number(r[6]) < now && Number(r[4]) > 0);
  const day = (r: unknown[] | undefined) => (r ? new Date(Number(r[0])).toISOString().slice(0, 10) : "");
  return { closes: done.map((r) => Number(r[4])), first: day(done[0]), last: day(done.at(-1)), source: "Binance spot daily bars" };
}
