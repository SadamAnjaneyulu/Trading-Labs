/**
 * Series that move on the same prices share held back days and tries: spot and perpetual, an index and its futures,
 * and a second feed of the same exchange. Testing one shows what the other did on those days. Pure, unit tested.
 */
import { INDICES, parseFuture } from "@/lib/holdings";

type Inst = { market: string; symbol: string };

/** Markets that are the same venue: Breeze's bars are kept apart from the exchange's own. */
const VENUES = [["nse", "nse_breeze"], ["bse", "bse_breeze"], ["binance", "binance-perp"]];

const markets = (market: string) => VENUES.find((v) => v.includes(market)) ?? [market];
const base = (symbol: string) => parseFuture(symbol)?.underlying ?? symbol;

export const underlying = (a: Inst) => `${markets(a.market)[0]}/${base(a.symbol)}`;

/** Every market and symbol the same prices can be stored under. `dated` stands for any expiry. */
export function twins(a: Inst) {
  const symbol = base(a.symbol);
  return markets(a.market).flatMap((market) => [
    { market, symbol, dated: false },
    { market, symbol: `${symbol}FUT`, dated: false },
    { market, symbol: `${symbol}_FUT_`, dated: true },
  ]);
}

/** Indices that rise and fall together, so a result on one tells what the others did. They share one split. */
const TOGETHER: Inst[] = [{ market: "nse", symbol: "NIFTY" }, { market: "nse", symbol: "BANKNIFTY" }, { market: "bse", symbol: "SENSEX" }];

/** The instrument with every other one that moves with it, itself first. */
export const sameMove = (a: Inst): Inst[] => {
  const own = underlying(a);
  return TOGETHER.some((t) => underlying(t) === own) ? [a, ...TOGETHER.filter((t) => underlying(t) !== own)] : [a];
};

/** An NSE share: not an index and not a future. */
export const isShare = (a: Inst) => a.market.toLowerCase() === "nse" && !(a.symbol.toUpperCase() in INDICES) && !parseFuture(a.symbol.toUpperCase());

/** Database filter for lock and look rows, whose series is market/symbol/timeframe. */
export const seriesFilters = (a: Inst) => twins(a).map((t) => ({ series: { startsWith: `${t.market}/${t.symbol}${t.dated ? "" : "/"}` } }));

/** Database filter for ledger rows, whose dataset names a market and a symbol. */
export const datasetFilters = (a: Inst) => twins(a).map((t) => ({
  AND: [{ dataset: { path: ["market"], equals: t.market } }, { dataset: { path: ["symbol"], ...(t.dated ? { string_starts_with: t.symbol } : { equals: t.symbol }) } }],
}));
