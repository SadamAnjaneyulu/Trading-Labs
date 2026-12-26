import "server-only";

import {
  buildSlices, INVERSE, nearest, OPTIONS_POLL_MS, readCandles, readDepth, readSummary, surfaceExpiries,
  type OptionCoin, type OptionsSnapshot, type TickerQuote,
} from "./deribitOptions";
import type { Closes, Level } from "./types";

/** Deribit's public API, no key (Coinbase owns Deribit). Daily closes come from Coinbase's public candles. */
const DERIBIT = "https://www.deribit.com/api/v2/public/";
const COINBASE = "https://api.exchange.coinbase.com/";
const MINUTE = 60_000;
const DEPTH_STRIKES = 2;
const TIMEOUT_MS = 5_000;
// Deribit allows about 20 public calls a second for each address; this keeps far below it.
const CALLS_PER_MINUTE = 300;
// get_order_book has its own, tighter limit: 1 a second with a burst of 5 (Deribit rate limit docs, read 26 Dec 2026).
const BOOK_BURST = 4;
const BOOK_GAP_MS = 1_100;

export class OptionsFeedError extends Error {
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

const summary: Cache<{ quotes: TickerQuote[]; at: number }> = new Map();
const index: Cache<{ price: number; at: number }> = new Map();
const depth: Cache<Map<string, Level[]>> = new Map();
const daily: Cache<Closes> = new Map();

let calls: number[] = [];
const blocked = new Map<string, { until: number; message: string; status: number }>();

let bookTokens = BOOK_BURST;
let bookRefilled = Date.now();
let bookQueue: Promise<void> = Promise.resolve();

/** Wait for a turn under get_order_book's own limit. Calls queue one behind another. */
function bookTurn(): Promise<void> {
  const turn = bookQueue.then(async () => {
    const now = Date.now();
    bookTokens = Math.min(BOOK_BURST, bookTokens + (now - bookRefilled) / BOOK_GAP_MS);
    bookRefilled = now;
    if (bookTokens < 1) {
      const wait = (1 - bookTokens) * BOOK_GAP_MS;
      await new Promise((done) => setTimeout(done, wait));
      bookTokens = 1;
      bookRefilled = Date.now();
    }
    bookTokens -= 1;
  });
  bookQueue = turn.catch(() => undefined);
  return turn;
}

function reserve() {
  const now = Date.now();
  calls = calls.filter((at) => now - at < MINUTE);
  if (calls.length >= CALLS_PER_MINUTE) throw new OptionsFeedError("The desk reached its Deribit request budget. Retrying shortly.", 503, 15);
  calls.push(now);
}

async function get<T>(host: typeof DERIBIT | typeof COINBASE, path: string, params: Record<string, string>): Promise<T> {
  const name = host === DERIBIT ? "Deribit" : "Coinbase";
  // A refused order book pauses only the order books, so the chain keeps updating from the summary.
  const lane = path === "get_order_book" ? host + path : host;
  const paused = () => {
    const pause = blocked.get(lane);
    if (pause && pause.until > Date.now()) throw new OptionsFeedError(pause.message, pause.status, Math.ceil((pause.until - Date.now()) / 1000));
  };
  paused();
  if (lane !== host) {
    await bookTurn();
    paused();
  }
  if (host === DERIBIT) reserve();
  const url = new URL(path, host);
  url.search = new URLSearchParams(params).toString();
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  } catch {
    throw new OptionsFeedError(`The desk could not reach ${name}. Retrying shortly.`, 502, 15);
  }
  if (response.status === 451 || response.status === 403) {
    const message = `${name} denied access from the desk server (HTTP ${response.status}).`;
    // Shows in the runtime logs which server region was refused.
    console.error(`${name} HTTP ${response.status} from region ${process.env.VERCEL_REGION ?? "local"}`);
    blocked.set(host, { until: Date.now() + MINUTE, message, status: 503 });
    throw new OptionsFeedError(message, 503, 60);
  }
  if (response.status === 429) {
    const message = `${name}'s request limit was reached. Retrying after the cooldown.`;
    blocked.set(lane, { until: Date.now() + 30_000, message, status: 503 });
    throw new OptionsFeedError(message, 503, 30);
  }
  if (!response.ok) throw new OptionsFeedError(`${name}'s market data request failed (HTTP ${response.status}).`, 502, 15);
  try {
    const body = await response.json() as T | { result: T };
    return host === DERIBIT ? (body as { result: T }).result : body as T;
  } catch {
    throw new OptionsFeedError(`${name} returned unreadable market data.`, 502, 15);
  }
}

const inverse = (base: OptionCoin) => INVERSE.includes(base);
const indexName = (base: OptionCoin) => `${base.toLowerCase()}_${inverse(base) ? "usd" : "usdc"}`;

function loadIndex(base: OptionCoin) {
  return fresh(index, base, OPTIONS_POLL_MS, async () => {
    const out = await get<{ index_price?: number }>(DERIBIT, "get_index_price", { index_name: indexName(base) });
    const price = Number(out?.index_price);
    if (!(price > 0) || !Number.isFinite(price)) throw new OptionsFeedError(`Deribit sent no index price for ${base}.`);
    return { price, at: Date.now() };
  });
}

function loadSummary(base: OptionCoin, price: number) {
  return fresh(summary, base, OPTIONS_POLL_MS, async () => {
    const raw = await get<unknown>(DERIBIT, "get_book_summary_by_currency", { currency: inverse(base) ? base : "USDC", kind: "option" });
    const at = Date.now();
    return { quotes: readSummary(raw, base, inverse(base) ? price : 1, at), at };
  });
}

function loadBooks(base: OptionCoin, expiry: string, quotes: TickerQuote[], price: number, at: number) {
  return fresh(depth, base + "/" + expiry + "/" + at, OPTIONS_POLL_MS, async () => {
    const wanted = [...new Set(nearest(quotes, expiry, price, DEPTH_STRIKES).map((q) => q.symbol))];
    const results = await Promise.allSettled(wanted.map(async (symbol) => {
      const raw = await get<Parameters<typeof readDepth>[0]>(DERIBIT, "get_order_book", { instrument_name: symbol, depth: "5" });
      return [symbol, readDepth(raw, inverse(base) ? price : 1)] as const;
    }));
    const books = new Map<string, Level[]>();
    for (const result of results) if (result.status === "fulfilled" && result.value[1].length) books.set(...result.value);
    return books;
  });
}

/** About 900 finished days, three pages of Coinbase's 300 a call. */
function loadCloses(base: OptionCoin) {
  return fresh(daily, base, 15 * MINUTE, async () => {
    const today = Math.floor(Date.now() / 86_400_000) * 86_400;
    const pages = await Promise.all([0, 1, 2].map((k) => get<unknown[][]>(COINBASE, `products/${base}-USD/candles`, {
      granularity: "86400", start: String(today - (k + 1) * 300 * 86_400), end: String(today - k * 300 * 86_400 - 86_400),
    })));
    const closes = readCandles(pages.flat());
    if (!closes.closes.length) throw new OptionsFeedError(`Coinbase sent no daily closes for ${base}.`);
    return closes;
  });
}

export async function optionsSnapshot(base: OptionCoin, requested?: string): Promise<OptionsSnapshot> {
  const underlying = await loadIndex(base);
  const market = await loadSummary(base, underlying.price);
  const now = Date.now();
  const quotes = market.quotes.filter((q) => Date.parse(q.expiry) > now);
  const expiries = [...new Set(quotes.map((q) => q.expiry))].sort();
  const expiry = requested && expiries.includes(requested) ? requested : expiries[0];
  if (!expiry) throw new OptionsFeedError(`Deribit lists no open ${base} options.`, 404, 60);
  const shown = surfaceExpiries(expiries, expiry);
  const { price } = underlying;
  const [books, closes] = await Promise.all([
    loadBooks(base, expiry, quotes, price, market.at),
    loadCloses(base).catch(() => null),
  ]);
  const at = Math.min(market.at, underlying.at);
  if (Date.now() - at >= 30_000) throw new OptionsFeedError("Deribit snapshot is stale. Waiting for fresh prices.", 502, 15);
  const slices = buildSlices(quotes, shown, books, price);
  if (!slices.length) throw new OptionsFeedError(`Deribit sent no ${base} quotes near the index price.`, 502, 15);
  return { chain: { at: new Date(at).toISOString(), slices }, closes, expiry, expiries, price, books: books.size };
}
