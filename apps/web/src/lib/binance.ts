/**
 * Binance public market data, read on demand. The engine serves history for backtests (engine/binance.py);
 * the live chart talks to Binance straight from the browser with the helpers below. No key, nothing stored. Pure.
 */
export type CryptoMarket = "binance" | "binance-perp";

export const CRYPTO_MARKETS: Record<CryptoMarket, { label: string; since: string; rest: string; stream: string; page: number }> = {
  binance: {
    label: "Spot", since: "2017-07-01", page: 1000,
    rest: "https://data-api.binance.vision/api/v3/klines", stream: "wss://data-stream.binance.vision/ws",
  },
  // Kline streams for perpetuals are only delivered on the /market path; other paths connect and stay silent.
  "binance-perp": {
    label: "Perpetual futures", since: "2019-09-01", page: 1500,
    rest: "https://fapi.binance.com/fapi/v1/klines", stream: "wss://fstream.binance.com/market/ws",
  },
};
export const isCryptoMarket = (m: string): m is CryptoMarket => Object.hasOwn(CRYPTO_MARKETS, m);

/** Bar lengths offered on the chart. The engine also reads 1s for spot. */
export const CRYPTO_TIMEFRAMES = ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
const SECONDS: Record<string, number> = { "1s": 1, "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };

/** Lines the agent reads next to the stored series. */
export const CRYPTO_NOTE = [
  "Read from Binance on demand, not stored (free, no loading step). Timeframes 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d. A start date is required; a session is one UTC day.",
  "binance/<PAIR>: spot, for example binance/BTCUSDT. History from the pair's listing (2017 at the earliest) to the last closed bar. Also 1s.",
  "binance-perp/<PAIR>: USD-M perpetual futures, for example binance-perp/BTCUSDT. History from 2019 at the earliest to the last day Binance has published, normally yesterday.",
  "point_value is 1 and contracts is the number of coins. Use days_per_year 365. Costs are a fixed amount per coin, while Binance charges a percentage of trade value, and perpetual funding payments are not included: say so with every result.",
].join("\n");

/** Bars a request covers, for the size estimate. Null when there is no usable start date. */
export function expectedBars(a: { market: CryptoMarket; timeframe: string; start?: string; end?: string }, now = Date.now()): number | null {
  const step = SECONDS[a.timeframe], from = Date.parse(a.start ?? "");
  if (!step || Number.isNaN(from)) return null;
  const to = a.end ? Date.parse(a.end) : now;
  if (Number.isNaN(to)) return null;
  return Math.max(0, Math.round((Math.min(to, now) - Math.max(from, Date.parse(CRYPTO_MARKETS[a.market].since))) / 1000 / step));
}

export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };

export function historyUrl(market: CryptoMarket, symbol: string, tf: string, before?: number): string {
  const { rest, page } = CRYPTO_MARKETS[market];
  const q = new URLSearchParams({ symbol, interval: tf, limit: String(page) });
  if (before != null) q.set("endTime", String(before * 1000 - 1));
  return `${rest}?${q}`;
}
export const streamUrl = (market: CryptoMarket, symbol: string, tf: string) => `${CRYPTO_MARKETS[market].stream}/${symbol.toLowerCase()}@kline_${tf}`;

const candle = (t: unknown, ...v: unknown[]): Candle | null => {
  const [open, high, low, close, volume] = v.map(Number);
  const time = Number(t) / 1000;
  return [time, open, high, low, close, volume].every(Number.isFinite) ? { time, open, high, low, close, volume } : null;
};

export function parseHistory(body: unknown): Candle[] {
  if (!Array.isArray(body)) throw new Error("Unexpected answer from Binance.");
  return body.map((r) => candle(r?.[0], r?.[1], r?.[2], r?.[3], r?.[4], r?.[5])).filter((c): c is Candle => c !== null);
}

/** One live update, or null for anything that is not a bar of this symbol and timeframe. */
export function parseStream(raw: string, symbol: string, tf: string): Candle | null {
  try {
    const m = JSON.parse(raw);
    if (m?.e !== "kline" || m.s !== symbol || m.k?.i !== tf) return null;
    return candle(m.k.t, m.k.o, m.k.h, m.k.l, m.k.c, m.k.v);
  } catch {
    return null;
  }
}

/** Merge by bar time, newest write wins, oldest first. */
export function mergeCandles(old: Candle[], next: Candle[]): Candle[] {
  const by = new Map(old.map((c) => [c.time, c]));
  for (const c of next) by.set(c.time, c);
  return [...by.values()].sort((a, b) => a.time - b.time);
}

/** Decimals needed to show these prices, from 2 (BTC) up to 8 (small coins). */
export function priceDecimals(price: number): number {
  return price >= 100 ? 2 : price >= 1 ? 4 : price >= 0.01 ? 6 : 8;
}
