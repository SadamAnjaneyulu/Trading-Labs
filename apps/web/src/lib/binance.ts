/**
 * Binance public market data, read on demand. The engine serves history for backtests (engine/binance.py);
 * the order book page talks to Binance straight from the browser (lib/orderbook.ts). No key, nothing stored. Pure.
 */
export type CryptoMarket = "binance" | "binance-perp";

export const CRYPTO_MARKETS: Record<CryptoMarket, { label: string; since: string; depth: string; levels: number; book: string; trades: string }> = {
  binance: {
    label: "Spot", since: "2017-07-01", levels: 5000,
    depth: "https://data-api.binance.vision/api/v3/depth",
    book: "wss://data-stream.binance.vision/ws", trades: "wss://data-stream.binance.vision/ws",
  },
  // Futures streams are split by path: the wrong one connects and stays silent.
  "binance-perp": {
    label: "Perpetual futures", since: "2019-09-01", levels: 1000,
    depth: "https://fapi.binance.com/fapi/v1/depth",
    book: "wss://fstream.binance.com/public/ws", trades: "wss://fstream.binance.com/market/ws",
  },
};
export const isCryptoMarket = (m: string): m is CryptoMarket => Object.hasOwn(CRYPTO_MARKETS, m);

const SECONDS: Record<string, number> = { "1s": 1, "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };

/** Lines the agent reads next to the stored series. */
export const CRYPTO_NOTE = [
  "Read from Binance on demand, not stored (free, no loading step). Timeframes 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d. A start date is required; a session is one UTC day.",
  "binance/<PAIR>: spot, for example binance/BTCUSDT. History from the pair's listing (2017 at the earliest) to the last closed bar. Also 1s.",
  "binance-perp/<PAIR>: USD-M perpetual futures, for example binance-perp/BTCUSDT. History from 2019 at the earliest to the last day Binance has published, normally yesterday.",
  "point_value is 1 and contracts is the number of coins. Use days_per_year 365. A test given no fee is charged the published taker fee per fill (spot 0.1%, perpetuals 0.05%). Perpetual funding payments are not included: say so with every perpetual result.",
  "Order book: order_book_study tests bid and ask size within 0.2% to 5% of the price, perpetuals only, from 2023. Backtests cannot read it.",
].join("\n");

/** Bars a request covers, for the size estimate. Null when there is no usable start date. */
export function expectedBars(a: { market: CryptoMarket; timeframe: string; start?: string; end?: string }, now = Date.now()): number | null {
  const step = SECONDS[a.timeframe], from = Date.parse(a.start ?? "");
  if (!step || Number.isNaN(from)) return null;
  const to = a.end ? Date.parse(a.end) : now;
  if (Number.isNaN(to)) return null;
  return Math.max(0, Math.round((Math.min(to, now) - Math.max(from, Date.parse(CRYPTO_MARKETS[a.market].since))) / 1000 / step));
}
