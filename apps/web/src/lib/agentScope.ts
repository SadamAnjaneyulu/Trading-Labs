import type { ChatMessage } from "./ai";

export const SCOPE_REPLY = "I can help with markets and Trading Labs. Ask about an instrument, market data, a strategy, a backtest, options, prop rules, or paper trading.";

const markets = /\b(?:markets?|trading|trades?|trader|equities|stocks?|indices|index options|commodities|forex|crypto(?:currency)?|binance|bitcoin|ethereum|\w+usdt|futures?|options chain|option chains?|options? pric(?:e|ing)|options? trad(?:e|ing)|call options?|put options?|exchange|brokers?|prop firms?|prop desk|prop sim|funded account|topstep|ftmo|groww|dhan|zerodha|icici direct|projectx|nifty|bank\s?nifty|sensex|mnq|mes|nq|cme|mcx|nse|bse|nasdaq|spx|spy|qqq|s&p\s*500|vix)\b/i;
const research = /\b(?:trading labs|back\s?test(?:s|ed|ing)?|in.sample|out.of.sample|holdout|walk.forward|sharpe|sortino|drawdown|profit factor|p\s*&\s*l|pnl|order book|order flow|market depth|bid.ask|spread|iv surface|volatility|greeks|delta hedg(?:e|ing)|ohlcv|candles?|slippage|position siz(?:e|ing)|risk management|paper trad(?:e|ing)|historical replay|opening range|mean reversion|momentum strateg(?:y|ies)|bollinger bands?|relative strength index|rsi|moving averages?|parquet|data lake|neon|hugging face|vercel)\b/i;
const symbols = /\b(?:ES|GC|MGC|CL|MCL|YM|MYM|RTY|M2K|BTC|ETH|SOL|BNB|XRP|DOGE|AAPL|MSFT|NVDA|TSLA)\b/;
const continuation = /^(?:yes|no|ok(?:ay)?|sure|go ahead|continue|proceed|run it|show me|do it|what does (?:that|it) mean|why|how so|what about (?:calls|puts|shorts|longs|that|the costs?)|(?:check|compare|explain|show|use|try|run) (?:it|that|those|the other one)|(?:what about|use|try) \d+ ?(?:m|h|d|minutes?|hours?|days?)(?: bars?)?)(?:[?!., ]*)$/i;

function hasMarketContext(text: string) {
  return markets.test(text) || research.test(text) || symbols.test(text);
}

// Keep explicit follow-ups usable without treating a previous market topic as blanket permission.
export function inAgentScope(history: ChatMessage[]) {
  const users = history.filter(m => m.role === "user" && m.content.trim());
  const latest = users.at(-1)?.content.trim().normalize("NFKC") ?? "";
  if (hasMarketContext(latest)) return true;
  if (!continuation.test(latest)) return false;
  // A short series of confirmations can follow one in-scope request. Stop at any change of topic.
  const prior = users.slice(-6, -1).reverse().find(m => !continuation.test(m.content.trim()));
  return !!prior && hasMarketContext(prior.content.normalize("NFKC"));
}
