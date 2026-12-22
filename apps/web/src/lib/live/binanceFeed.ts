import "server-only";

import {
  BINANCE_POLL_MS, buildSlices, nearest, readDepth, readKlines, readOpenInterest, readTicker,
  type BinanceAsset, type BinanceSnapshot, type TickerQuote,
} from "./binanceOptions";
import type { Closes, Level } from "./types";

const OPTIONS = "https://eapi.binance.com/eapi/v1/";
const SPOT = "https://data-api.binance.vision/api/v3/";
const MINUTE = 60_000;
const DEPTH_MS = BINANCE_POLL_MS;
const DEPTH_STRIKES = 2;
const TIMEOUT_MS = 5_000;

export class BinanceFeedError extends Error {
  constructor(message: string, readonly status = 502, readonly retryAfter?: number) {
    super(message);
  }
}

type Cache<T> = Map<string, { until: number; result: Promise<T> }>;

/** Share public data and in-flight requests across desk sessions in this process. */
function fresh<T>(cache: Cache<T>, key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.until > now) return cached.result;
  for (const [k, entry] of cache) if (entry.until <= now) cache.delete(k);
  const result = load();
  const entry = { until: Infinity, result };
  cache.set(key, entry);
  void result.then(
    () => { entry.until = Date.now() + ttl; },
    () => { entry.until = Date.now() + 5_000; },
  );
  return result;
}

const ticker: Cache<{ quotes: TickerQuote[]; at: number }> = new Map();
const index: Cache<{ price: number; at: number }> = new Map();
const depth: Cache<Map<string, Level[]>> = new Map();
const interest: Cache<Map<string, number>> = new Map();
const daily: Cache<Closes> = new Map();

// Binance allows 400/min per egress IP. Each all-symbol ticker costs 40 and
// a 10-level depth request costs 2. Reserve room for index and ticker refreshes.
let weight: { at: number; cost: number; optional: boolean }[] = [];
const blocked = new Map<string, { until: number; message: string; status: number }>();

function reserve(cost: number, optional: boolean) {
  const now = Date.now();
  weight = weight.filter((req) => now - req.at < MINUTE);
  const used = weight.reduce((sum, req) => sum + req.cost, 0);
  const extras = weight.reduce((sum, req) => sum + (req.optional ? req.cost : 0), 0);
  if (used + cost > 375 || (optional && extras + cost > 165)) {
    throw new BinanceFeedError("The desk reached its Binance request budget. Retrying shortly.", 503, 15);
  }
  weight.push({ at: now, cost, optional });
}

function retrySeconds(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : fallback;
}

async function get<T>(host: typeof OPTIONS | typeof SPOT, path: string, params: Record<string, string>,
  cost: number, optional = false): Promise<T> {
  const pause = blocked.get(host);
  if (pause && pause.until > Date.now()) {
    throw new BinanceFeedError(pause.message, pause.status, Math.ceil((pause.until - Date.now()) / 1000));
  }
  if (host === OPTIONS) reserve(cost, optional);
  const url = new URL(path, host);
  url.search = new URLSearchParams(params).toString();
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new BinanceFeedError("The desk could not reach Binance. Retrying shortly.", 502, 15);
  }
  if (response.status === 451 || response.status === 403) {
    const message = response.status === 451
      ? "Binance restricts access from the desk server's region."
      : "Binance denied access from the desk server (HTTP 403).";
    // Shows in the runtime logs which server region Binance refused.
    console.error(`Binance HTTP ${response.status} from region ${process.env.VERCEL_REGION ?? "local"} for ${new URL(host).host}`);
    blocked.set(host, { until: Date.now() + MINUTE, message, status: 503 });
    throw new BinanceFeedError(message, 503, 60);
  }
  if (response.status === 429 || response.status === 418) {
    const seconds = retrySeconds(response.headers.get("Retry-After"), response.status === 418 ? 120 : 30);
    const message = "Binance's request limit was reached. Retrying after the cooldown.";
    const until = Math.max(blocked.get(host)?.until ?? 0, Date.now() + seconds * 1000);
    blocked.set(host, { until, message, status: 503 });
    throw new BinanceFeedError(message, 503, seconds);
  }
  if (!response.ok) throw new BinanceFeedError(`Binance's market data request failed (HTTP ${response.status}).`, 502, 15);
  try {
    return await response.json() as T;
  } catch {
    throw new BinanceFeedError("Binance returned unreadable market data.", 502, 15);
  }
}

function loadTicker() {
  return fresh(ticker, "", BINANCE_POLL_MS, async () => {
    const raw = await get<unknown>(OPTIONS, "ticker", {}, 40);
    if (!Array.isArray(raw)) throw new BinanceFeedError("Binance returned unreadable option quotes.");
    const at = Date.now();
    return { quotes: readTicker(raw, at), at };
  });
}

function loadIndex(base: BinanceAsset) {
  return fresh(index, base, BINANCE_POLL_MS, async () => {
    const out = await get<{ indexPrice?: string; time?: number }>(OPTIONS, "index", { underlying: base + "USDT" }, 1);
    const price = Number(out?.indexPrice);
    if (!(price > 0) || !Number.isFinite(price)) throw new BinanceFeedError(`Binance sent no index price for ${base}.`);
    const now = Date.now();
    const at = typeof out.time === "number" && out.time > 0 ? Math.min(now, out.time) : now;
    if (now - at >= 30_000) throw new BinanceFeedError(`Binance's ${base} index price is stale.`);
    return { price, at };
  });
}

function loadBooks(base: BinanceAsset, expiry: string, quotes: TickerQuote[], price: number, tickerAt: number) {
  return fresh(depth, base + "/" + expiry + "/" + tickerAt, DEPTH_MS, async () => {
    const wanted = [...new Set(nearest(quotes, expiry, price, DEPTH_STRIKES).map((q) => q.symbol))];
    const results = await Promise.allSettled(wanted.map(async (symbol) => {
      const raw = await get<Parameters<typeof readDepth>[0]>(OPTIONS, "depth", { symbol, limit: "10" }, 2, true);
      return [symbol, readDepth(raw)] as const;
    }));
    const books = new Map<string, Level[]>();
    for (const result of results) {
      if (result.status === "fulfilled" && result.value[1].length) books.set(...result.value);
    }
    return books;
  });
}

function loadInterest(base: BinanceAsset, expiry: string) {
  return fresh(interest, base + "/" + expiry, MINUTE, async () => {
    const expiration = expiry.slice(2, 10).replaceAll("-", "");
    return readOpenInterest(await get(OPTIONS, "openInterest", { underlyingAsset: base, expiration }, 2, true));
  });
}

function loadCloses(base: BinanceAsset) {
  return fresh(daily, base, 15 * MINUTE, async () => {
    const rows = await get<unknown[][]>(SPOT, "klines", { symbol: base + "USDT", interval: "1d", limit: "1000" }, 0);
    const closes = readKlines(rows);
    if (!closes.closes.length) throw new BinanceFeedError(`Binance sent no daily closes for ${base}.`);
    return closes;
  });
}

export async function binanceSnapshot(base: BinanceAsset, requested?: string): Promise<BinanceSnapshot> {
  const [market, underlying] = await Promise.all([loadTicker(), loadIndex(base)]);
  const now = Date.now();
  const quotes = market.quotes.filter((q) => q.base === base && Date.parse(q.expiry) > now);
  const expiries = [...new Set(quotes.map((q) => q.expiry))].sort();
  const expiry = requested && expiries.includes(requested) ? requested : expiries[0];
  if (!expiry) throw new BinanceFeedError(`Binance lists no open ${base} options.`, 404, 60);
  const shown = expiries.slice(expiries.indexOf(expiry), expiries.indexOf(expiry) + 3);
  const { price } = underlying;
  const [oi, books, closes] = await Promise.all([
    loadInterest(base, expiry).catch(() => new Map<string, number>()),
    loadBooks(base, expiry, quotes, price, market.at),
    loadCloses(base).catch(() => null),
  ]);
  const at = Math.min(market.at, underlying.at);
  if (Date.now() - at >= 30_000) throw new BinanceFeedError("Binance snapshot is stale. Waiting for fresh prices.", 502, 15);
  const slices = buildSlices(quotes, shown, books, oi, price);
  if (!slices.length) throw new BinanceFeedError(`Binance sent no ${base} quotes near the index price.`, 502, 15);
  return {
    chain: { at: new Date(at).toISOString(), slices },
    closes, expiry, expiries, price, books: books.size,
  };
}
