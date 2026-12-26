/**
 * Live US prices. Indices from Yahoo Finance's chart endpoint (the one yfinance reads), shares and ETFs from
 * Alpaca's free plan: consolidated SIP bars up to 15 minutes ago, IEX for the newest 15 minutes.
 */
import { offsetMs } from "./candles";
import { usIndices, usTicker, type UsLive } from "./session";
import type { SessionBar } from "./sessionBars";

export type UsInstrument = { venue: "us"; product: UsLive; symbol: string };
type Bars = { bars: SessionBar[]; source: string };
export type UsQuote = { price: number; at: number; source: string };

export class UsFeedError extends Error {}

const MINUTE = 60_000;
const DAY_MS = 86_400_000;
/** Alpaca's free plan reads SIP only when the end is at least 15 minutes old. One more minute of margin. */
export const SIP_LAG_MS = 16 * MINUTE;
const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/";
const ALPACA = "https://data.alpaca.markets/v2/stocks/";
const ALPACA_SINCE = "2016-01-01T00:00:00Z";

export function usInstrument(product: string | null, symbol: string): UsInstrument | null {
  if (product === "index") return usIndices.some(([code]) => code === symbol) ? { venue: "us", product, symbol } : null;
  if (product === "stock") return usTicker.test(symbol) ? { venue: "us", product, symbol } : null;
  return null;
}

const etMinute = (at: number) => { const local = new Date(at + offsetMs(at, "us")); return local.getUTCHours() * 60 + local.getUTCMinutes(); };
export const etDay = (at: number) => new Date(at + offsetMs(at, "us")).toISOString().slice(0, 10);
/** A one minute (or finer than a day) bar that opens inside 09:30 to 16:00 New York time. */
export const regular = (at: number) => { const m = etMinute(at); return m >= 570 && m < 960; };

function priced(at: number, o: unknown, h: unknown, l: unknown, c: unknown, v?: unknown): SessionBar | null {
  const [open, high, low, close] = [o, h, l, c].map(Number);
  if (!Number.isSafeInteger(at) || ![open, high, low, close].every((x) => Number.isFinite(x) && x > 0)) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
  const volume = Number(v);
  return volume > 0 ? { at, open, high, low, close, volume } : { at, open, high, low, close };
}

const sorted = (rows: SessionBar[]) => [...new Map(rows.map((r) => [r.at, r])).values()].sort((a, b) => a.at - b.at);

/** The finished regular hours bars of the newest session in `rows`. */
export function lastSession(rows: SessionBar[], now: number): SessionBar[] {
  const done = sorted(rows).filter((b) => regular(b.at) && b.at + MINUTE <= now);
  const day = done.length ? etDay(done.at(-1)!.at) : "";
  return done.filter((b) => etDay(b.at) === day);
}

// ---------------------------------------------------------------- Yahoo Finance

type YahooChart = { chart?: { result?: { meta?: { regularMarketPrice?: number; regularMarketTime?: number }; timestamp?: number[];
  indicators?: { quote?: { open?: unknown[]; high?: unknown[]; low?: unknown[]; close?: unknown[] }[] } }[]; error?: { description?: string } | null } };

/** Bars from a Yahoo chart reply. Index volume is left out, as for every index on the desk. */
export function parseYahoo(body: unknown): { bars: SessionBar[]; quote?: { price: number; at: number } } {
  const result = (body as YahooChart)?.chart?.result?.[0];
  const q = result?.indicators?.quote?.[0];
  const bars: SessionBar[] = [];
  for (const [i, t] of (result?.timestamp ?? []).entries()) {
    const row = priced(t * 1000, q?.open?.[i], q?.high?.[i], q?.low?.[i], q?.close?.[i]);
    if (row) bars.push(row);
  }
  const price = Number(result?.meta?.regularMarketPrice), at = Number(result?.meta?.regularMarketTime) * 1000;
  return { bars: sorted(bars), quote: price > 0 && at > 0 ? { price, at } : undefined };
}

async function yahoo(symbol: string, interval: string, range: string, freshFor = 0) {
  const code = usIndices.find(([c]) => c === symbol)?.[2];
  if (!code) throw new UsFeedError("Choose a US index.");
  let res: Response;
  try {
    res = await fetch(`${YAHOO}${encodeURIComponent(code)}?${new URLSearchParams({ interval, range, includePrePost: "false" })}`, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(12_000),
      ...(freshFor ? { next: { revalidate: freshFor } } : { cache: "no-store" as const }),
    });
  } catch { throw new UsFeedError("Yahoo Finance did not answer."); }
  if (res.status === 429) throw new UsFeedError("Yahoo Finance is limiting requests from the desk server. Try again in a minute.");
  if (!res.ok) throw new UsFeedError(`Yahoo Finance refused the request (${res.status}).`);
  return parseYahoo(await res.json().catch(() => null));
}

/** Yahoo interval and range for each chart timeframe: the finest it keeps for that reach. */
export function yahooPlan(tf: number): [string, string] {
  if (tf <= 3) return ["1m", "8d"];
  if (tf <= 15) return ["5m", "60d"];
  if (tf === 30) return ["30m", "60d"];
  if (tf < 1440) return ["60m", "730d"];
  return tf < 10080 ? ["1d", "10y"] : ["1wk", "10y"];
}

// ---------------------------------------------------------------- Alpaca

function alpacaKeys() {
  const id = process.env.ALPACA_KEY_ID?.trim(), secret = process.env.ALPACA_SECRET_KEY?.trim();
  if (!id || !secret) throw new UsFeedError("Alpaca keys are not set. Add ALPACA_KEY_ID and ALPACA_SECRET_KEY to the web project on Vercel.");
  return { "APCA-API-KEY-ID": id, "APCA-API-SECRET-KEY": secret };
}

async function alpacaGet(path: string, params: URLSearchParams) {
  let res: Response;
  try {
    res = await fetch(`${ALPACA}${path}?${params}`, { headers: alpacaKeys(), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
  } catch (e) { if (e instanceof UsFeedError) throw e; throw new UsFeedError("Alpaca did not answer."); }
  if (res.status === 401 || res.status === 403) throw new UsFeedError("Alpaca refused the keys. Check ALPACA_KEY_ID and ALPACA_SECRET_KEY on Vercel.");
  if (res.status === 429) throw new UsFeedError("Alpaca's limit of 200 calls a minute is reached. Wait a minute.");
  if (res.status === 422 || res.status === 404) throw new UsFeedError("Alpaca has no such ticker.");
  if (!res.ok) throw new UsFeedError(`Alpaca refused the request (${res.status}).`);
  return res.json().catch(() => null) as Promise<unknown>;
}

type AlpacaBar = { t?: string; o?: number; h?: number; l?: number; c?: number; v?: number };
export function parseAlpaca(body: unknown, dropVolume = false): { bars: SessionBar[]; next?: string } {
  const page = body as { bars?: AlpacaBar[] | null; next_page_token?: string | null } | null;
  const bars: SessionBar[] = [];
  for (const b of page?.bars ?? []) {
    const row = priced(Date.parse(b.t ?? ""), b.o, b.h, b.l, b.c, dropVolume ? undefined : b.v);
    if (row) bars.push(row);
  }
  return { bars, next: page?.next_page_token ?? undefined };
}

async function alpacaBars(symbol: string, timeframe: string, start: number, end: number, feed: "sip" | "iex", dropVolume = false) {
  if (end <= start) return [];
  const rows: SessionBar[] = [];
  let token: string | undefined;
  for (let page = 0; page < 6; page++) {
    const params = new URLSearchParams({ timeframe, start: new Date(start).toISOString(), end: new Date(end).toISOString(), feed, limit: "10000", adjustment: "split" });
    if (token) params.set("page_token", token);
    const { bars, next } = parseAlpaca(await alpacaGet(`${encodeURIComponent(symbol)}/bars`, params), dropVolume);
    rows.push(...bars);
    if (!next) break;
    token = next;
  }
  return rows;
}

/** SIP bars that end 16 minutes ago and IEX one minute bars after that. IEX volume is a small share of the market, so it is left out. */
export function joinFeeds(sip: SessionBar[], iex: SessionBar[], cut: number): SessionBar[] {
  return sorted([...sip.filter((b) => b.at < cut), ...iex.filter((b) => b.at >= cut)]);
}

/** Alpaca timeframe and reach in days for each chart timeframe. Daily and weekly reach back to 2016. */
export function alpacaPlan(tf: number): [string, number] {
  if (tf <= 3) return ["1Min", 8];
  if (tf <= 15) return ["5Min", 60];
  if (tf < 1440) return ["30Min", 365];
  return [tf < 10080 ? "1Day" : "1Week", 0];
}

// ---------------------------------------------------------------- what the routes call

const SOURCE = { index: "Yahoo Finance", stock: "Alpaca (SIP, newest 15 min IEX)" } as const;

/** One minute bars of today's regular session, or of the last one when today has none yet. */
export async function usSessionBars(instrument: UsInstrument, now = Date.now()): Promise<Bars> {
  const { product, symbol } = instrument;
  if (product === "index") return { bars: lastSession((await yahoo(symbol, "1m", "8d")).bars, now), source: SOURCE.index };
  const cut = now - now % MINUTE - SIP_LAG_MS, start = now - 8 * DAY_MS;
  const [sip, iex] = await Promise.all([
    alpacaBars(symbol, "1Min", start, cut, "sip"), alpacaBars(symbol, "1Min", cut, now, "iex", true),
  ]);
  return { bars: lastSession(joinFeeds(sip, iex, cut), now), source: SOURCE.stock };
}

/** Past bars for the chart, in the finest bars that suit `tf`. Intraday bars are regular hours only. */
export async function usHistoryBars(instrument: UsInstrument, tf: number, now = Date.now()): Promise<Bars> {
  const { product, symbol } = instrument;
  let bars: SessionBar[];
  if (product === "index") {
    const [interval, range] = yahooPlan(tf);
    bars = (await yahoo(symbol, interval, range)).bars;
  } else {
    const [timeframe, days] = alpacaPlan(tf);
    const start = days ? now - days * DAY_MS : Date.parse(ALPACA_SINCE);
    bars = await alpacaBars(symbol, timeframe, start, now - now % MINUTE - SIP_LAG_MS, "sip");
  }
  return { bars: tf < 1440 ? bars.filter((b) => regular(b.at)) : bars, source: SOURCE[product] };
}

/** The newest price: Yahoo's last index value, or Alpaca's last IEX trade. Shared for a few seconds between viewers. */
export async function usQuote(instrument: UsInstrument): Promise<UsQuote> {
  const { product, symbol } = instrument;
  if (product === "index") {
    const { quote } = await yahoo(symbol, "1m", "1d", 4);
    if (!quote) throw new UsFeedError("Yahoo Finance sent no price.");
    return { ...quote, source: SOURCE.index };
  }
  const body = await alpacaGet(`${encodeURIComponent(symbol)}/trades/latest`, new URLSearchParams({ feed: "iex" })) as { trade?: { p?: number; t?: string } } | null;
  const price = Number(body?.trade?.p), at = Date.parse(body?.trade?.t ?? "");
  if (!(price > 0) || !Number.isFinite(at)) throw new UsFeedError("Alpaca sent no trade for this ticker.");
  return { price, at, source: "Alpaca IEX" };
}
