/**
 * Binance European options, read by the browser from public endpoints. No key, nothing stored.
 * The options API allows 400 request weight a minute (its exchangeInfo, read 2026-12-22), so the book is asked
 * for the strikes near the money only; the others show the best bid and ask from the all symbol ticker.
 */
import type { Closes, Level, Quote, Right, Slice } from "./types";

const API = "https://eapi.binance.com/eapi/v1";
const KLINES = "https://data-api.binance.vision/api/v3/klines";
/** Strikes each side of the money whose five level book is read. 42 calls every DEPTH_MS stays under the limit. */
export const DEPTH_STRIKES = 10;
export const DEPTH_MS = 10_000;
export const TICKER_MS = 15_000;

export type BinanceContract = { symbol: string; base: string; expiry: string; strike: number; right: Right };
export type TickerQuote = BinanceContract & { bid?: number; ask?: number; ltp?: number; volume?: number };

const positive = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
const size = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };

/** "BTC-260925-145000-C". Binance options expire at 08:00 UTC. */
export function parseSymbol(symbol: string): BinanceContract | null {
  const m = /^([A-Z0-9]+)-(\d\d)(\d\d)(\d\d)-(\d+(?:\.\d+)?)-(C|P)$/.exec(symbol);
  if (!m || !(Number(m[5]) > 0)) return null;
  return { symbol, base: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}T08:00:00Z`, strike: Number(m[5]), right: m[6] as Right };
}

export function readTicker(rows: unknown, now = Date.now()): TickerQuote[] {
  if (!Array.isArray(rows)) throw new Error("Binance sent no option quotes.");
  return rows.flatMap((r: Record<string, unknown>) => {
    const c = parseSymbol(String(r.symbol));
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
export function nearest(quotes: TickerQuote[], expiry: string, price: number, count = DEPTH_STRIKES): TickerQuote[] {
  const rows = quotes.filter((q) => q.expiry === expiry);
  const strikes = [...new Set(rows.map((q) => q.strike))].sort((a, b) => a - b);
  let at = strikes.findIndex((k) => k >= price);
  if (at < 0) at = strikes.length - 1;
  const kept = new Set(strikes.slice(Math.max(0, at - count), at + count + 1));
  return rows.filter((q) => kept.has(q.strike));
}

/** The chosen expiry with books where they were read, then the expiries after it from the ticker. */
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

async function get<T>(url: string, signal: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error("Binance could not be reached from this browser.");
  }
  if (res.status === 429 || res.status === 418) throw new Error("Binance's request limit was reached. Waiting.");
  if (!res.ok) throw new Error(`Binance refused the request (HTTP ${res.status}).`);
  return res.json() as Promise<T>;
}

export const fetchTicker = async (signal: AbortSignal) => readTicker(await get(`${API}/ticker`, signal));

export async function fetchIndex(base: string, signal: AbortSignal): Promise<number> {
  const out = await get<{ indexPrice?: string }>(`${API}/index?underlying=${base}USDT`, signal);
  const price = positive(out.indexPrice);
  if (!price) throw new Error(`Binance sent no index price for ${base}.`);
  return price;
}

export async function fetchBooks(symbols: string[], signal: AbortSignal): Promise<Map<string, Level[]>> {
  const out = new Map<string, Level[]>();
  const results = await Promise.allSettled(symbols.map(async (symbol) => {
    out.set(symbol, readDepth(await get(`${API}/depth?symbol=${symbol}&limit=10`, signal)));
  }));
  const failed = results.find((r) => r.status === "rejected");
  if (failed && !out.size) throw (failed as PromiseRejectedResult).reason;
  return out;
}

export async function fetchOpenInterest(base: string, expiry: string, signal: AbortSignal): Promise<Map<string, number>> {
  const day = expiry.slice(2, 4) + expiry.slice(5, 7) + expiry.slice(8, 10);
  const rows = await get<{ symbol: string; sumOpenInterest: string }[]>(`${API}/openInterest?underlyingAsset=${base}&expiration=${day}`, signal);
  return new Map(rows.flatMap((r) => { const v = size(r.sumOpenInterest); return v === undefined ? [] : [[r.symbol, v]]; }));
}

/** Completed UTC days of the spot pair. */
export function readKlines(rows: unknown[][], now = Date.now()): Closes {
  const done = rows.filter((r) => Number(r[6]) < now && Number(r[4]) > 0);
  const day = (r: unknown[] | undefined) => (r ? new Date(Number(r[0])).toISOString().slice(0, 10) : "");
  return { closes: done.map((r) => Number(r[4])), first: day(done[0]), last: day(done.at(-1)), source: "Binance spot daily bars" };
}

export const fetchCloses = async (base: string, signal: AbortSignal) =>
  readKlines(await get<unknown[][]>(`${KLINES}?symbol=${base}USDT&interval=1d&limit=1000`, signal));
