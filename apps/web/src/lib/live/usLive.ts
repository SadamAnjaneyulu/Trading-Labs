/**
 * Live US prices, all from Yahoo Finance's chart endpoint (the one yfinance reads): indices, shares and ETFs,
 * and CME Group futures, which Yahoo shows 10 minutes late (COMEX gold 30).
 */
import { offsetMs } from "./candles";
import { usFuturesLive, usIndices, usTicker, type UsLive } from "./session";
import type { SessionBar } from "./sessionBars";

export type UsInstrument = { venue: "us"; product: UsLive; symbol: string };
type Bars = { bars: SessionBar[]; source: string };
export type UsQuote = { price: number; at: number; source: string };

export class UsFeedError extends Error {}

const MINUTE = 60_000;
const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/";
const SOURCE = "Yahoo Finance";

export function usInstrument(product: string | null, symbol: string): UsInstrument | null {
  if (product === "index") return usIndices.some(([code]) => code === symbol) ? { venue: "us", product, symbol } : null;
  if (product === "futures") return usFuturesLive.some(([code]) => code === symbol) ? { venue: "us", product, symbol } : null;
  if (product === "stock") return usTicker.test(symbol) ? { venue: "us", product, symbol } : null;
  return null;
}

/** Yahoo's own symbol: ^GSPC for the S&P 500, ES=F for the front E-mini, BRK-B for BRK.B. */
export function yahooSymbol({ product, symbol }: UsInstrument): string {
  if (product === "index") return usIndices.find(([c]) => c === symbol)![2];
  if (product === "futures") return usFuturesLive.find(([c]) => c === symbol)![2];
  return symbol.replace(".", "-");
}

const etMinute = (at: number) => { const local = new Date(at + offsetMs(at, "us")); return local.getUTCHours() * 60 + local.getUTCMinutes(); };
export const etDay = (at: number) => new Date(at + offsetMs(at, "us")).toISOString().slice(0, 10);
/** A bar finer than a day that opens inside 09:30 to 16:00 New York time. */
export const regular = (at: number) => { const m = etMinute(at); return m >= 570 && m < 960; };

function priced(at: number, o: unknown, h: unknown, l: unknown, c: unknown, v?: unknown): SessionBar | null {
  const [open, high, low, close] = [o, h, l, c].map((x) => (x == null ? NaN : Number(x)));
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

type YahooChart = { chart?: { result?: { meta?: { regularMarketPrice?: number; regularMarketTime?: number; chartPreviousClose?: number }; timestamp?: number[];
  indicators?: { quote?: { open?: unknown[]; high?: unknown[]; low?: unknown[]; close?: unknown[]; volume?: unknown[] }[] } }[] } };

/** Bars from a Yahoo chart reply. `volume` false leaves it out, as for every index on the desk. */
export function parseYahoo(body: unknown, volume = true): { bars: SessionBar[]; quote?: { price: number; at: number } } {
  const result = (body as YahooChart)?.chart?.result?.[0];
  const q = result?.indicators?.quote?.[0];
  const bars: SessionBar[] = [];
  for (const [i, t] of (result?.timestamp ?? []).entries()) {
    const row = priced(t * 1000, q?.open?.[i], q?.high?.[i], q?.low?.[i], q?.close?.[i], volume ? q?.volume?.[i] : undefined);
    if (row) bars.push(row);
  }
  const price = Number(result?.meta?.regularMarketPrice), at = Number(result?.meta?.regularMarketTime) * 1000;
  return { bars: sorted(bars), quote: price > 0 && at > 0 ? { price, at } : undefined };
}

/** Yahoo's reply for one of its own tickers; `name` is what the desk calls it in an error. */
async function chart(ticker: string, name: string, interval: string, range: string, freshFor = 0): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${YAHOO}${encodeURIComponent(ticker)}?${new URLSearchParams({ interval, range, includePrePost: "false" })}`, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(12_000),
      ...(freshFor ? { next: { revalidate: freshFor } } : { cache: "no-store" as const }),
    });
  } catch { throw new UsFeedError("Yahoo Finance did not answer."); }
  if (res.status === 404) throw new UsFeedError(`Yahoo Finance has no ${name}.`);
  if (res.status === 429) throw new UsFeedError("Yahoo Finance is limiting requests from the desk server. Try again in a minute.");
  if (!res.ok) throw new UsFeedError(`Yahoo Finance refused the request (${res.status}).`);
  return res.json().catch(() => null);
}

async function yahoo(instrument: UsInstrument, interval: string, range: string, freshFor = 0) {
  const body = await chart(yahooSymbol(instrument), instrument.symbol, interval, range, freshFor);
  return parseYahoo(body, instrument.product !== "index");
}

/** Yahoo interval and range for each chart timeframe: the finest it keeps for that reach. */
export function yahooPlan(tf: number): [string, string] {
  if (tf <= 3) return ["1m", "8d"];
  if (tf <= 15) return ["5m", "60d"];
  if (tf === 30) return ["30m", "60d"];
  if (tf < 1440) return ["60m", "730d"];
  return tf < 10080 ? ["1d", "10y"] : ["1wk", "10y"];
}

/** One minute bars of today's regular session, or of the last one when today has none yet. */
export async function usSessionBars(instrument: UsInstrument, now = Date.now()): Promise<Bars> {
  return { bars: lastSession((await yahoo(instrument, "1m", "8d")).bars, now), source: SOURCE };
}

/** Past bars for the chart, in the finest bars that suit `tf`. Intraday bars are regular hours only. */
export async function usHistoryBars(instrument: UsInstrument, tf: number): Promise<Bars> {
  const [interval, range] = yahooPlan(tf);
  const { bars } = await yahoo(instrument, interval, range);
  return { bars: tf < 1440 ? bars.filter((b) => regular(b.at)) : bars, source: SOURCE };
}

/** The newest price Yahoo has. Shared for a few seconds between viewers. */
export async function usQuote(instrument: UsInstrument): Promise<UsQuote> {
  const { quote } = await yahoo(instrument, "1m", "1d", 4);
  if (!quote) throw new UsFeedError("Yahoo Finance sent no price.");
  return { ...quote, source: SOURCE };
}

/**
 * The newest price of any Yahoo ticker and the close before its session, for a change on the day. Never cached.
 * A one day range makes `chartPreviousClose` that close in every exchange's own time zone.
 */
export async function yahooDay(ticker: string, name: string): Promise<{ price: number; at: number; previous: number | null }> {
  const body = await chart(ticker, name, "1d", "1d");
  const { quote } = parseYahoo(body);
  if (!quote) throw new UsFeedError("Yahoo Finance sent no price.");
  const previous = Number((body as YahooChart).chart?.result?.[0]?.meta?.chartPreviousClose);
  return { ...quote, previous: previous > 0 ? previous : null };
}
