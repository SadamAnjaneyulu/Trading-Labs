/**
 * Published base costs per instrument, read from official and broker pages, so a new instrument starts
 * from real numbers instead of an empty form. Every value is editable on the Market data page, and the
 * source line is saved with the instrument so the agent and the user can see where a number came from.
 *
 * Indian futures charges are a percentage of contract value, but the desk's cost model is a fixed
 * amount per contract. The Indian rows are therefore one lot's round trip at the reference price given
 * in the source line: higher index levels cost more, lower ones less.
 *
 * Slippage has no published source. The values below are an assumption (two ticks per market fill)
 * and are labelled as one.
 */
import { INDICES, parseFuture } from "./holdings";
export type BaseCost = {
  name: string;
  assetClass: "Index future" | "Commodity future";
  exchange: string;
  currency: string;
  timezone: string;
  tickSize: number;
  pointValue: number;
  costPerContract: number;
  slippagePoints: number;
  source: string;
};

const US_COMMISSION = "Tradovate Free plan, per side: commission $0.39, clearing $0.19 (Tradovate commissions page, as of 7 Dec 2026)";
const NFA = "NFA fee $0.01 per side from 1 Jul 2026 (NFA)";
const EMINI = "Round trip $5.14 = 2 x ($1.39 CME exchange and NFA fees + $0.19 clearing + $0.99 commission). Tradovate Free plan (Tradovate commissions page, read 24 Dec 2026).";
const SLIP = "Slippage is an assumption, not a published figure: 2 ticks per market fill.";
const INDIA =
  "Charges read 20 Dec 2026: STT 0.05% of sell value (NSE, Finance Act 2026, from 1 Apr 2026), stamp duty 0.002% of buy value, SEBI fee Rs 10 per crore each side, GST 18% on brokerage, exchange and SEBI fees, brokerage Rs 20 per order (Zerodha charges page).";

export const BASE_COSTS: Record<string, BaseCost> = {
  MNQ: {
    name: "Micro E-mini Nasdaq-100", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.25, pointValue: 2, costPerContract: 1.88, slippagePoints: 0.5,
    source: `CME contract specs: $2 per point, tick 0.25. Round trip $1.88 = 2 x ($0.35 CME exchange fee + $0.01 NFA + $0.19 clearing + $0.39 commission). ${US_COMMISSION}; ${NFA}. ${SLIP}`,
  },
  MES: {
    name: "Micro E-mini S&P 500", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.25, pointValue: 5, costPerContract: 1.88, slippagePoints: 0.5,
    source: `CME contract specs: $5 per point, tick 0.25. Round trip $1.88 = 2 x ($0.35 CME exchange fee + $0.01 NFA + $0.19 clearing + $0.39 commission). ${US_COMMISSION}; ${NFA}. ${SLIP}`,
  },
  ES: {
    name: "E-mini S&P 500", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.25, pointValue: 50, costPerContract: 5.14, slippagePoints: 0.5,
    source: `CME contract specs: $50 per point, tick 0.25. ${EMINI} ${SLIP}`,
  },
  NQ: {
    name: "E-mini Nasdaq-100", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.25, pointValue: 20, costPerContract: 5.14, slippagePoints: 0.5,
    source: `CME contract specs: $20 per point, tick 0.25. ${EMINI} ${SLIP}`,
  },
  YM: {
    name: "E-mini Dow", assetClass: "Index future", exchange: "CBOT", currency: "USD", timezone: "America/Chicago",
    tickSize: 1, pointValue: 5, costPerContract: 5.14, slippagePoints: 2,
    source: `CME contract specs: $5 per point, tick 1. ${EMINI} ${SLIP}`,
  },
  RTY: {
    name: "E-mini Russell 2000", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.1, pointValue: 50, costPerContract: 5.14, slippagePoints: 0.2,
    source: `CME contract specs: $50 per point, tick 0.10. ${EMINI} ${SLIP}`,
  },
  MYM: {
    name: "Micro E-mini Dow", assetClass: "Index future", exchange: "CBOT", currency: "USD", timezone: "America/Chicago",
    tickSize: 1, pointValue: 0.5, costPerContract: 1.88, slippagePoints: 2,
    source: `CME contract specs: $0.50 per point, tick 1. Round trip $1.88 = 2 x ($0.36 exchange and NFA fees + $0.19 clearing + $0.39 commission). ${US_COMMISSION}. ${SLIP}`,
  },
  M2K: {
    name: "Micro E-mini Russell 2000", assetClass: "Index future", exchange: "CME", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.1, pointValue: 5, costPerContract: 1.88, slippagePoints: 0.2,
    source: `CME contract specs: $5 per point, tick 0.10. Round trip $1.88 = 2 x ($0.36 exchange and NFA fees + $0.19 clearing + $0.39 commission). ${US_COMMISSION}. ${SLIP}`,
  },
  MGC: {
    name: "Micro Gold", assetClass: "Commodity future", exchange: "COMEX", currency: "USD", timezone: "America/Chicago",
    tickSize: 0.1, pointValue: 10, costPerContract: 2.58, slippagePoints: 0.2,
    source: `CME contract specs: 10 troy ounces, $10 per point, tick 0.10. Round trip $2.58 = 2 x ($0.70 COMEX exchange fee, from Tradovate's itemised exchange plus NFA line of $0.71 + $0.01 NFA + $0.19 clearing + $0.39 commission). ${US_COMMISSION}; ${NFA}. ${SLIP}`,
  },
  NIFTYFUT: {
    name: "Nifty 50 futures", assetClass: "Index future", exchange: "NSE", currency: "INR", timezone: "Asia/Kolkata",
    tickSize: 0.05, pointValue: 65, costPerContract: 990, slippagePoints: 0.1,
    source: `NSE: lot size 65 (from 30 Dec 2025, current for Dec 2026 to Feb 2027 contracts), tick Rs 0.05. Round trip Rs 990 for one lot at Nifty 25,652 (16 Dec 2026 close, about Rs 16.67 lakh): STT Rs 834, NSE transaction charge 0.00183% each side Rs 61, stamp Rs 33, SEBI Rs 3, GST Rs 19, brokerage Rs 40. ${INDIA} ${SLIP}`,
  },
  BANKNIFTYFUT: {
    name: "Nifty Bank futures", assetClass: "Index future", exchange: "NSE", currency: "INR", timezone: "Asia/Kolkata",
    tickSize: 0.2, pointValue: 30, costPerContract: 1126, slippagePoints: 0.4,
    source: `Lot size 30 (Quantsapp lot size page, Dec 2026). Round trip Rs 1,126 for one lot at Nifty Bank 63,580 (17 Dec 2026 close, about Rs 19.07 lakh): STT Rs 954, NSE transaction charge 0.00183% each side Rs 70, stamp Rs 38, SEBI Rs 4, GST Rs 20, brokerage Rs 40. ${INDIA} Tick Rs 0.20 is an assumption. ${SLIP}`,
  },
  SENSEXFUT: {
    name: "Sensex futures", assetClass: "Index future", exchange: "BSE", currency: "INR", timezone: "Asia/Kolkata",
    tickSize: 0.05, pointValue: 20, costPerContract: 925, slippagePoints: 0.1,
    source: `BSE: lot size 20 and contract value about Rs 16.81 lakh (Quantsapp lot size page, Dec 2026), tick Rs 0.05. BSE charges no transaction fee on index futures (notice 20240927-37, unchanged by notice 20261217-21). Round trip Rs 925 for one lot: STT Rs 840, stamp Rs 34, SEBI Rs 3, GST Rs 8, brokerage Rs 40. ${INDIA} ${SLIP}`,
  },
};

/** Base costs for a lake symbol, by its exact key, a common alias (NIFTY, SENSEX) or its prices as traded (ES_RAW). */
export function baseCostFor(symbol: string): BaseCost | null {
  const s = symbol.trim().toUpperCase().replace(/_RAW$/, "");
  return BASE_COSTS[s] ?? BASE_COSTS[`${s}FUT`] ?? null;
}

/** Says so when a run used a point value other than the published lot, which scales every rupee or dollar figure. */
export function lotWarning(symbol: unknown, execution: unknown): string | null {
  const used = (execution as { point_value?: unknown } | null | undefined)?.point_value;
  if (typeof symbol !== "string" || typeof used !== "number") return null;
  const base = baseCostFor(symbol);
  if (!base || base.pointValue === used) return null;
  return `CHECK THE LOT SIZE: this run used point value ${used}, but the published value for ${symbol} is ${base.pointValue}. Profit, loss, return and drawdown change with it.`;
}

/**
 * Crypto exchanges charge a percentage of the value of each fill, which a fixed amount per contract cannot
 * express. The backtest fills at market, so this is the taker rate. Coinbase Advanced spot, lowest tier, India and
 * other international markets: 0.10% taker (0.90% in the US), effective 16 Sep 2026, as
 * reported by CryptoDaily and read 26 Dec 2026; Coinbase's own fee page could not be read from here. Check it against
 * the fee page of your own account and save the instrument with your rate if it differs.
 */
export const EXCHANGE_FEE_PCT: Record<string, number> = { coinbase: 0.1 };

/**
 * Indian charges as a percentage of each fill, for series with no fixed cost of their own. Read 22 Dec 2026 from the
 * Zerodha charges page and NSE's levies page: half of the round trip, so buy and sell add up to the real total.
 * Delivery: STT 0.1% each side, NSE 0.00307% each side, stamp 0.015%, SEBI, GST; the flat depository fee is not included.
 * Intraday: STT 0.025% on the sale, brokerage 0.03% each side (its cap of Rs 20 an order is ignored, which is the dearer case).
 * Index: the futures round trip used for NIFTYFUT above, Rs 990 on Rs 16.67 lakh.
 */
export const INDIA_FEE_PCT = { delivery: 0.111, intraday: 0.053, index: 0.03 };

/** An index or any future. NIFTYBEES starts like an index but is a share, and pays share charges. */
const paysFutures = (symbol: string) => symbol in INDICES || parseFuture(symbol) !== null;

/** The published charge per fill for an Indian series, or null when the market is not Indian. */
export function indiaFee(market: string, symbol: string, overnight: boolean): { pct: number; what: string } | null {
  if (!/^(nse|bse)$/i.test(market)) return null;
  if (paysFutures(symbol.toUpperCase())) return { pct: INDIA_FEE_PCT.index, what: "index futures" };
  return overnight ? { pct: INDIA_FEE_PCT.delivery, what: "share delivery" } : { pct: INDIA_FEE_PCT.intraday, what: "intraday share" };
}

type Priced = { market?: unknown; execution?: unknown };

/** The request with the published fee filled in where a crypto market was given none. A given fee, 0 included, is kept. */
export function withExchangeFee<T>(args: T): { args: T; added: boolean } {
  const a = (args ?? {}) as Priced & { ideas?: unknown };
  if (Array.isArray(a.ideas)) {
    const ideas = a.ideas.map((i) => withExchangeFee(i));
    return ideas.some((i) => i.added) ? { args: { ...a, ideas: ideas.map((i) => i.args) } as T, added: true } : { args, added: false };
  }
  const fee = typeof a.market === "string" ? EXCHANGE_FEE_PCT[a.market] : undefined;
  if (fee === undefined || !a.execution || typeof a.execution !== "object" || (a.execution as { fee_pct?: unknown }).fee_pct !== undefined)
    return { args, added: false };
  return { args: { ...a, execution: { ...a.execution, fee_pct: fee } } as T, added: true };
}
