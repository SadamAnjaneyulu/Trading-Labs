import { indices, usEquities, usFutures } from "./session";
import { market } from "./breeze";
import type { BarsResult } from "../engine";
import { MOST_PAGES as PAGES } from "./candles";

/** `volume` is left out where nothing is traded, as on an index. */
export type SessionBar = { at: number; open: number; high: number; low: number; close: number; volume?: number };

type ProviderInstrument =
  | { venue: "india"; product: "cash"; symbol: string }
  | { venue: "india"; product: "future"; symbol: string; expiry: string }
  | { venue: "crypto"; product: "spot" | "perp"; symbol: string }
  | { venue: "crypto"; product: "future"; symbol: string; expiry: string };

type StoredInstrument = { venue: "us"; product: "cash" | "future"; symbol: string; market: string; date: string };
type Instrument = ProviderInstrument | StoredInstrument;

export type BreezeLogin = { appKey: string; sessionToken: string };
type Bars = { bars: SessionBar[]; source: string };

export class SessionBarsError extends Error {
  constructor(message: string, readonly login = false) {
    super(message);
  }
}

const MINUTE = 60_000;
const DAY_MS = 86_400_000;
const IST_OFFSET = 330 * MINUTE;
const BREEZE_HISTORY = "https://breezeapi.icicidirect.com/api/v2/historicalcharts";
const BINANCE_SPOT = "https://data-api.binance.vision/api/v3/klines";
const BINANCE_USD_M = "https://fapi.binance.com/fapi/v1/klines";
const BINANCE_COIN_M = "https://dapi.binance.com/dapi/v1/klines";
const INDIA_INDICES = new Set<string>(indices.map(([code]) => code));
const NEW_YORK = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });

function validDay(day: string | null): day is string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
}

export function sessionInstrument(query: URLSearchParams): Instrument | null {
  if (["venue", "product", "symbol", "expiry", "date", "market"].some((key) => query.getAll(key).length > 1)) return null;
  const venue = query.get("venue"), product = query.get("product"), symbol = query.get("symbol") ?? "";
  const expiry = query.get("expiry"), date = query.get("date"), storedMarket = query.get("market");
  if (venue === "us") {
    if ((product !== "future" && product !== "cash") || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(symbol) || expiry !== null || !validDay(date)) return null;
    const market = storedMarket ?? (product === "future" ? "cme" : "nyse");
    return (product === "future" ? usFutures : usEquities).includes(market) ? { venue, product, symbol, market, date } : null;
  }
  if (date !== null || storedMarket !== null) return null;
  if (product === "future" ? !validDay(expiry) : expiry !== null) return null;
  if (venue === "india" && /^[A-Z0-9&-]{2,20}$/.test(symbol)) {
    if (product === "cash") return { venue, product, symbol };
    if (product === "future" && expiry && INDIA_INDICES.has(symbol)) return { venue, product, symbol, expiry };
  }
  if (venue === "crypto" && /^[A-Z0-9]{1,20}$/.test(symbol)) {
    if (product === "spot" || product === "perp") return { venue, product, symbol };
    if (product === "future" && expiry) return { venue, product, symbol, expiry };
  }
  return null;
}

function number(value: unknown): number {
  return typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
}

function bar(at: number, prices: unknown[], start: number, end: number, volume?: unknown): SessionBar | null {
  return at % MINUTE !== 0 || at < start || at + MINUTE > end ? null : priced(at, prices, volume);
}

function priced(at: number, prices: unknown[], volume?: unknown): SessionBar | null {
  if (!Number.isSafeInteger(at)) return null;
  const [open, high, low, close] = prices.map(number);
  if (![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
  const traded = number(volume);
  return traded > 0 ? { at, open, high, low, close, volume: traded } : { at, open, high, low, close };
}

function sortedBars(rows: SessionBar[]): SessionBar[] {
  return [...new Map(rows.map((row) => [row.at, row])).values()].sort((a, b) => a.at - b.at);
}

async function json(url: string, error: string, headers?: HeadersInit): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetch(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
    const body: unknown = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch {
    throw new SessionBarsError(error);
  }
}

export function breezeAt(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)) return NaN;
  return Date.parse(value.replace(" ", "T") + "+05:30");
}

type India = Extract<Instrument, { venue: "india" }>;

const istDay = (at: number) => new Date(at + IST_OFFSET).toISOString().slice(0, 10);
const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

/** One call for Breeze candles between two India dates, both included. It returns at most 1,000 of them. */
async function breezeRows(instrument: India, login: BreezeLogin, interval: string, from: string, to: string) {
  const { symbol, product } = instrument;
  const exchanges = market(symbol);
  const params = new URLSearchParams({
    interval, from_date: `${from}T00:00:00.000Z`, to_date: `${to}T23:59:59.000Z`, stock_code: symbol,
    exch_code: product === "future" ? exchanges.options : exchanges.cash, product_type: product === "future" ? "futures" : "cash",
  });
  if (product === "future") {
    params.set("expiry_date", `${instrument.expiry}T07:00:00.000Z`);
    params.set("right", "others");
    params.set("strike_price", "0");
  }
  return breezeCandles(params, login);
}

/** One history call with the given query. An empty list means ICICI has no candles for it. */
export async function breezeCandles(params: URLSearchParams, login: BreezeLogin) {
  const error = "ICICI Breeze could not load the session bars.";
  const { status, body } = await json(`${BREEZE_HISTORY}?${params}`, error, {
    "Content-Type": "application/json", "X-SessionToken": login.sessionToken, apikey: login.appKey,
  });
  const packet = body as { Status?: unknown; Error?: unknown; Success?: unknown } | null;
  const code = number(packet?.Status) || status;
  const reason = typeof packet?.Error === "string" ? packet.Error.toLowerCase() : "";
  if ([status, code].some((item) => item === 401 || item === 403) || reason.includes("session")) {
    throw new SessionBarsError("Log in to ICICI on the Brokers page to load session bars.", true);
  }
  if (reason.includes("limit") && reason.includes("exceed")) {
    throw new SessionBarsError("ICICI's call limit is reached. It allows 100 calls a minute, so wait a minute.");
  }
  if (reason.includes("no data")) return [];
  if (status !== 200 || code !== 200 || reason || !Array.isArray(packet?.Success)) throw new SessionBarsError(error);
  return packet.Success.filter((row): row is Record<string, unknown> => !!row && typeof row === "object");
}

/** The finished one minute bars of regular hours between two India dates. One call holds two sessions. */
export async function minuteBars(instrument: India, login: BreezeLogin, from: string, to: string, now = Date.now()): Promise<SessionBar[]> {
  const rows: SessionBar[] = [];
  for (const row of await breezeRows(instrument, login, "1minute", from, to)) {
    const at = breezeAt(row.datetime);
    if (!Number.isFinite(at)) continue;
    const day = istDay(at);
    if (day < from || day > to) continue;
    const start = Date.parse(`${day}T09:15:00+05:30`), end = Math.min(now, Date.parse(`${day}T15:30:00+05:30`));
    const parsed = bar(at, [row.open, row.high, row.low, row.close], start, end, row.volume);
    if (parsed) rows.push(parsed);
  }
  return sortedBars(rows);
}

/** The finished one minute bars of one India session. An empty list means ICICI has none for that day. */
export async function dayBars(instrument: India, login: BreezeLogin, day: string, now = Date.now()): Promise<SessionBar[]> {
  return minuteBars(instrument, login, day, day, now);
}

/** One-minute bars of today, or of the last session when today has none yet or the market is shut. */
async function indiaBars(instrument: India, login: BreezeLogin, now: number): Promise<Bars> {
  const source = "ICICI Breeze";
  for (let back = 0; back < 8; back++) {
    const day = istDay(now - back * DAY_MS);
    const start = Date.parse(`${day}T09:15:00+05:30`);
    if (Math.min(now, Date.parse(`${day}T15:30:00+05:30`)) - start < MINUTE || (back && weekend(day))) continue;
    const rows = await dayBars(instrument, login, day, now);
    if (rows.length) return { bars: rows, source };
  }
  return { bars: [], source };
}

function binanceContract(instrument: Extract<Instrument, { venue: "crypto" }>) {
  const { symbol, product } = instrument;
  if (product !== "future") {
    const pair = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
    return product === "spot"
      ? { pair, endpoint: BINANCE_SPOT, limit: 1000, source: "Binance Spot" }
      : { pair, endpoint: BINANCE_USD_M, limit: 1500, source: "Binance USD-M Futures" };
  }
  const usdM = symbol.endsWith("USDT");
  const pair = usdM || symbol.endsWith("USD") ? symbol : `${symbol}USD`;
  const expiry = instrument.expiry.slice(2).replaceAll("-", "");
  return {
    pair: `${pair}_${expiry}`, endpoint: usdM ? BINANCE_USD_M : BINANCE_COIN_M, limit: 1500,
    source: usdM ? "Binance USD-M Futures" : "Binance COIN-M Futures",
  };
}

async function cryptoBars(instrument: Extract<Instrument, { venue: "crypto" }>, now: number): Promise<Bars> {
  const { pair, endpoint, limit, source } = binanceContract(instrument);
  const start = Date.parse(new Date(now).toISOString().slice(0, 10));
  const end = now - now % MINUTE;
  const rows: SessionBar[] = [];
  for (let from = start; from < end; from += limit * MINUTE) {
    const until = Math.min(end, from + limit * MINUTE);
    const params = new URLSearchParams({
      symbol: pair, interval: "1m", startTime: String(from), endTime: String(until - 1), limit: String((until - from) / MINUTE),
    });
    const error = "Binance could not load the session bars for this instrument.";
    const { status, body } = await json(`${endpoint}?${params}`, error);
    if (status === 451 || status === 403) throw new SessionBarsError("Binance denied access from the desk server for this product.");
    if (status === 418 || status === 429) throw new SessionBarsError("Binance rate limit reached. Try again in a few minutes.");
    if (status !== 200 || !Array.isArray(body)) throw new SessionBarsError(error);
    for (const row of body) {
      if (!Array.isArray(row)) continue;
      const parsed = bar(number(row[0]), row.slice(1, 5), from, until, row[5]);
      if (parsed) rows.push(parsed);
    }
  }
  return { bars: sortedBars(rows), source };
}

export async function sessionBars(instrument: ProviderInstrument, login?: BreezeLogin, now = Date.now()): Promise<Bars> {
  if (instrument.venue === "crypto") return cryptoBars(instrument, now);
  if (!login) throw new SessionBarsError("Log in to ICICI on the Brokers page to load session bars.", true);
  return indiaBars(instrument, login, now);
}

// ---------------------------------------------------------------- past bars for the chart
const BINANCE_INTERVAL: Record<number, string> = { 1: "1m", 3: "3m", 5: "5m", 15: "15m", 30: "30m", 60: "1h", 240: "4h", 1440: "1d", 10080: "1w" };

/** Calls to Breeze for one timeframe. Each stays under its 1,000 candles: a session is 375 one-minute bars. */
function breezePlan(tf: number, now: number): { interval: string; ranges: [string, string][] } {
  if (tf >= 1440) return { interval: "1day", ranges: [[istDay(now - 1400 * DAY_MS), istDay(now)]] };
  const weekdays: string[] = [];
  for (let back = 0; weekdays.length < 75; back++) if (!weekend(istDay(now - back * DAY_MS))) weekdays.push(istDay(now - back * DAY_MS));
  const chunks = (size: number, count: number) =>
    Array.from({ length: count }, (_, i): [string, string] => [weekdays[(i + 1) * size - 1], weekdays[i * size]]);
  if (tf <= 3) return { interval: "1minute", ranges: chunks(2, 3) };       // 6 sessions
  if (tf <= 15) return { interval: "5minute", ranges: chunks(12, 3) };     // 36 sessions
  return { interval: "30minute", ranges: chunks(70, 1) };                  // 70 sessions
}

/**
 * Past bars for drawing. Crypto comes back in the timeframe asked for, newest bar still forming; `limit`
 * asks for only the newest few. India comes back in the finest bars Breeze holds that suit the timeframe.
 */
/** Most pages of past Binance bars one request may read. Kept in ./candles so the browser can use it. */
export { MOST_PAGES } from "./candles";

/**
 * Past bars for the chart and the live models. Crypto reads `pages` runs of `limit` bars back from now, each ending where
 * the next newer one starts, so more history than one Binance answer holds can come back.
 */
export async function historyBars(instrument: ProviderInstrument, tf: number, login?: BreezeLogin, limit = 1000, now = Date.now(), pages = 1): Promise<Bars> {
  if (instrument.venue === "crypto") {
    const { pair, endpoint, source } = binanceContract(instrument);
    const error = "Binance could not load past bars for this instrument.";
    const span = limit * tf * MINUTE, count = Math.min(Math.max(1, Math.floor(pages)), PAGES);
    const answers = await Promise.all(Array.from({ length: count }, (_, i) => {
      const query = new URLSearchParams({ symbol: pair, interval: BINANCE_INTERVAL[tf], limit: String(limit) });
      if (i > 0) query.set("endTime", String(now - i * span - 1));
      return json(`${endpoint}?${query}`, error);
    }));
    const rows: SessionBar[] = [];
    for (const { status, body } of answers) {
      if (status === 451 || status === 403) throw new SessionBarsError("Binance denied access from the desk server for this product.");
      if (status === 418 || status === 429) throw new SessionBarsError("Binance rate limit reached. Try again in a few minutes.");
      if (status !== 200 || !Array.isArray(body)) throw new SessionBarsError(error);
      for (const row of body) {
        if (!Array.isArray(row)) continue;
        const parsed = priced(number(row[0]), row.slice(1, 5), row[5]);
        if (parsed) rows.push(parsed);
      }
    }
    return { bars: sortedBars(rows), source };
  }
  if (!login) throw new SessionBarsError("Log in to ICICI on the Brokers page to load session bars.", true);
  const { interval, ranges } = breezePlan(tf, now);
  const found = await Promise.all(ranges.map(([from, to]) => breezeRows(instrument, login, interval, from, to)));
  const rows: SessionBar[] = [];
  for (const row of found.flat()) {
    // A daily candle is stamped with its date; only the date is used.
    const at = interval === "1day" ? Date.parse(`${String(row.datetime ?? "").slice(0, 10)}T00:00:00+05:30`) : breezeAt(row.datetime);
    if (interval !== "1day") {
      const clockNow = new Date(at + IST_OFFSET).toISOString().slice(11, 16);
      if (!(clockNow >= "09:00" && clockNow < "15:30")) continue;
    }
    const parsed = priced(at, [row.open, row.high, row.low, row.close], row.volume);
    if (parsed) rows.push(parsed);
  }
  return { bars: sortedBars(rows), source: "ICICI Breeze" };
}

/** Past bars of a stored US series up to and including the chosen session, regular hours only. */
export async function storedHistory(instrument: StoredInstrument, tf: number, read: (query: LakeQuery) => Promise<BarsResult>): Promise<Bars> {
  const { market, symbol, date } = instrument;
  const days = tf <= 3 ? 7 : tf <= 15 ? 30 : tf < 1440 ? 120 : 400;
  const end = Date.parse(`${date}T00:00:00Z`) + 2 * DAY_MS;
  const { columns } = await read({
    market, symbol, timeframe: "1m", start: new Date(end - (days + 2) * DAY_MS).toISOString(), end: new Date(end).toISOString(),
    resample_minutes: tf < 1440 ? tf : 1440, hours: "09:30-16:00 America/New_York", limit: 20_000,
  });
  const { ts = [], session_date: held = [], open, high, low, close, volume } = columns;
  const rows: SessionBar[] = [];
  for (const [i, stamp] of ts.entries()) {
    if (typeof stamp !== "string" || String(held[i]) > date) continue;
    const parsed = priced(Date.parse(stamp), [open?.[i], high?.[i], low?.[i], close?.[i]], volume?.[i]);
    if (parsed) rows.push(parsed);
  }
  return { bars: sortedBars(rows), source: "Stored market data" };
}

type LakeQuery = { market: string; symbol: string; timeframe: string; start: string; end: string; limit: number; resample_minutes?: number; hours?: string };

export async function storedSessionBars(instrument: StoredInstrument, read: (query: LakeQuery) => Promise<BarsResult>, now = Date.now()): Promise<Bars> {
  const { market, symbol, date } = instrument;
  const source = "Stored market data";
  // Both regular-session boundaries use the New York offset at noon UTC, after any DST change on this day.
  const offset = NEW_YORK.formatToParts(new Date(`${date}T12:00:00Z`)).find(({ type }) => type === "timeZoneName")?.value.slice(3);
  const start = Date.parse(`${date}T09:30:00${offset}`);
  const end = Math.min(Date.parse(`${date}T16:00:00${offset}`), now - now % MINUTE);
  if (end - start < MINUTE) return { bars: [], source };

  const { columns } = await read({ market, symbol, timeframe: "1m", start: new Date(start).toISOString(), end: new Date(end).toISOString(), limit: 1800 });
  const { ts = [], session_date: days = [], open, high, low, close, volume } = columns;
  const rows: SessionBar[] = [];
  for (const [i, stamp] of ts.entries()) {
    if (typeof stamp !== "string" || days[i] !== date) continue;
    const parsed = bar(Date.parse(stamp), [open?.[i], high?.[i], low?.[i], close?.[i]], start, end, volume?.[i]);
    if (parsed) rows.push(parsed);
  }
  return { bars: sortedBars(rows), source };
}

/** The Indian cash session as the store reads it. */
export const INDIA_HOURS = "09:15-15:30 Asia/Kolkata";

/**
 * Stored past sessions of an Indian index on `tf` minute bars, read from its one minute bars, for the days before
 * `before`. Each bar is stamped at its start, as ICICI's are, so the two can be joined day by day.
 */
export async function storedDays(market: string, symbol: string, tf: number, before: string, days: number,
  read: (query: LakeQuery) => Promise<BarsResult>): Promise<Bars> {
  const end = Date.parse(`${before}T00:00:00+05:30`);
  const { columns } = await read({
    market, symbol, timeframe: "1m", start: new Date(end - days * DAY_MS).toISOString(), end: new Date(end).toISOString(),
    hours: INDIA_HOURS, limit: 60_000, ...(tf > 1 ? { resample_minutes: tf } : {}),
  });
  const { ts = [], open, high, low, close, volume } = columns;
  const rows: SessionBar[] = [];
  for (const [i, stamp] of ts.entries()) {
    const at = typeof stamp === "string" ? Date.parse(stamp) : NaN;
    if (!(at < end)) continue;
    const parsed = priced(at, [open?.[i], high?.[i], low?.[i], close?.[i]], volume?.[i]);
    if (parsed) rows.push(parsed);
  }
  return { bars: sortedBars(rows), source: "Stored market data" };
}
