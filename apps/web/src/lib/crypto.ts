/**
 * Crypto on the desk comes from Coinbase, read on demand and never stored. The engine reads history for backtests
 * (engine/coinbase.py) with the Advanced Trade key in its settings; the order book page talks to Coinbase's public
 * Advanced Trade feed straight from the browser (lib/orderbook.ts). Pure.
 */
export type CryptoMarket = "coinbase";
export const CRYPTO_MARKET: CryptoMarket = "coinbase";
export const isCryptoMarket = (m: string): m is CryptoMarket => m === CRYPTO_MARKET;

/** The coins the desk follows: the pairs the daily history job stores and the live pages offer. BNB is not on Coinbase. */
export const COINS = ["BTC", "ETH", "SOL", "XRP", "DOGE"] as const;
export type Coin = (typeof COINS)[number];
export const COIN_NAMES: Record<Coin, string> = { BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana", XRP: "XRP", DOGE: "Dogecoin" };

/** Public market data feed, no key (Coinbase Advanced Trade docs, read 26 Dec 2026). */
export const COINBASE_FEED = "wss://advanced-trade-ws.coinbase.com";

/** "btc", "BTCUSDT", "btc/usd" and "BTC-USDC" are all Coinbase's BTC-USD. Another quote, such as BTC-EUR, is kept. */
export function cryptoSymbol(text: string): string {
  const s = text.trim().toUpperCase();
  const pair = /^([A-Z0-9]{2,10})[-/_ ]([A-Z]{3,5})$/.exec(s);
  if (pair) return `${pair[1]}-${/^USD[TC]?$/.test(pair[2]) ? "USD" : pair[2]}`;
  const joined = s.replace(/[^A-Z0-9]/g, "");
  const m = /^([A-Z0-9]{2,10}?)(USDT|USDC|USD)$/.exec(joined);
  return m ? `${m[1]}-USD` : `${joined}-USD`;
}

/** The coin of a pair: BTC-USD is BTC. */
export const coinOf = (symbol: string) => cryptoSymbol(symbol).split("-")[0];

/** Bar sizes Coinbase sends. Others, such as 3m or 10m, are built from the largest of these that fits. */
export const COINBASE_SIZES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"];
/** Coinbase's first bars (BTC-USD, 2015). */
export const CRYPTO_SINCE = "2015-07-20";
const SECONDS: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400 };

/** Lines the agent reads next to the stored series. */
export const CRYPTO_NOTE = [
  "Crypto is Coinbase spot, read on demand and never stored (no loading step): market coinbase, pairs such as coinbase/BTC-USD, ETH-USD, SOL-USD, XRP-USD, DOGE-USD. Timeframes 1m, 5m, 15m, 30m, 1h, 4h, 1d; others are built from them. A start date is required; a session is one UTC day. History from the pair's listing (2015 at the earliest) to the last closed bar.",
  "One read takes at most 1,500,000 bars (about 3 years of 1m). Coinbase publishes no bar for a minute without trades, so quiet minutes are missing, not filled.",
  "point_value is 1 and contracts is the number of coins. Use days_per_year 365. A test given no fee is charged Coinbase Advanced Trade's published taker fee per fill. There are no crypto perpetuals, futures or order book history on the desk.",
].join("\n");

/** Bars a request covers, for the size estimate. Null when there is no usable start date. */
export function expectedBars(a: { timeframe: string; start?: string; end?: string }, now = Date.now()): number | null {
  const step = SECONDS[a.timeframe], from = Date.parse(a.start ?? "");
  if (!step || Number.isNaN(from)) return null;
  const to = a.end ? Date.parse(a.end) : now;
  if (Number.isNaN(to)) return null;
  return Math.max(0, Math.round((Math.min(to, now) - Math.max(from, Date.parse(CRYPTO_SINCE))) / 1000 / step));
}
