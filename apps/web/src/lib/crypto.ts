/**
 * Crypto on the desk comes from Coinbase. History is stored in the lake by the engine (engine/coinbase.py, run every
 * day by the "Coinbase history" workflow) as market `coinbase`, symbol `BTC-USD`, timeframes 1m, 1h and 1d.
 * The order book page talks to Coinbase's public Advanced Trade feed straight from the browser (lib/orderbook.ts).
 * No key, no account. Pure.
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

/** Lines the agent reads next to the stored series. */
export const CRYPTO_NOTE = [
  "Crypto is Coinbase spot, stored in the lake as market coinbase: coinbase/BTC-USD, ETH-USD, SOL-USD, XRP-USD, DOGE-USD. Stored timeframes 1m, 1h and 1d; other sizes are built from them. A session is one UTC day. A new day is added every morning (00:20 UTC).",
  "Coinbase publishes no bar for a minute without trades, so quiet minutes are missing, not filled.",
  "point_value is 1 and contracts is the number of coins. Use days_per_year 365. A test given no fee is charged Coinbase Advanced Trade's published taker fee per fill. There are no crypto perpetuals, futures or order book history on the desk.",
].join("\n");
