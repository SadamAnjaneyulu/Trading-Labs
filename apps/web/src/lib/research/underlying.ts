/**
 * Series that move on the same prices share held back days and tries: spot and perpetual, an index and its futures,
 * and a second feed of the same exchange. Testing one shows what the other did on those days. Pure, unit tested.
 */
import { INDICES, parseFuture } from "@/lib/holdings";

type Inst = { market: string; symbol: string };

/** Held back days of an all stocks test lock every NSE share under this one series name. */
export const ALL_SHARES_SERIES = "nse/*/";

/** Markets that are the same venue: Breeze's bars are kept apart from the exchange's own; CBOT is CME's exchange. */
const VENUES = [["nse", "nse_breeze"], ["bse", "bse_breeze"], ["binance", "binance-perp", "coinbase"], ["cme", "cbot"]];

/** One coin's name on each crypto market: earlier tries and held back days on Binance's BTCUSDT count for Coinbase's BTC-USD. */
const CRYPTO = new Set(VENUES[2]);
const coin = (symbol: string) => symbol.toUpperCase().replace(/[-/_]?(USDT|USDC|USD)$/, "");
const cryptoName = (market: string, c: string) => (market === "coinbase" ? `${c}-USD` : `${c}USDT`);

/** Every name one US index trades under: the stitched series, the prices as traded and the micro contract. */
const US_INDEX = [["ES", "MES"], ["NQ", "MNQ"], ["YM", "MYM"], ["RTY", "M2K"]]
  .map((names) => names.flatMap((n) => [n, `${n}_RAW`]));

const markets = (market: string) => VENUES.find((v) => v.includes(market)) ?? [market];
const family = (market: string, symbol: string) =>
  markets(market)[0] === "cme" ? US_INDEX.find((f) => f.includes(symbol)) : undefined;
const base = (market: string, symbol: string) =>
  CRYPTO.has(market) ? cryptoName("binance", coin(symbol)) : family(market, symbol)?.[0] ?? parseFuture(symbol)?.underlying ?? symbol;

export const underlying = (a: Inst) => `${markets(a.market)[0]}/${base(a.market, a.symbol)}`;

/** Every market and symbol the same prices can be stored under. `dated` stands for any expiry. */
export function twins(a: Inst) {
  const symbol = base(a.market, a.symbol), names = family(a.market, symbol);
  if (CRYPTO.has(a.market)) return markets(a.market).map((market) => ({ market, symbol: cryptoName(market, coin(symbol)), dated: false }));
  if (names) return markets(a.market).flatMap((market) => names.map((name) => ({ market, symbol: name, dated: false })));
  return markets(a.market).flatMap((market) => [
    { market, symbol, dated: false },
    { market, symbol: `${symbol}FUT`, dated: false },
    { market, symbol: `${symbol}_FUT_`, dated: true },
  ]);
}

/** Indices that rise and fall together, so a result on one tells what the others did. Each group shares one split. */
const TOGETHER: Inst[][] = [
  [{ market: "nse", symbol: "NIFTY" }, { market: "nse", symbol: "BANKNIFTY" }, { market: "bse", symbol: "SENSEX" }],
  US_INDEX.map(([symbol]) => ({ market: "cme", symbol })),
];

/** The instrument with every other one that moves with it, itself first. */
export const sameMove = (a: Inst): Inst[] => {
  const own = underlying(a), group = TOGETHER.find((g) => g.some((t) => underlying(t) === own));
  return group ? [a, ...group.filter((t) => underlying(t) !== own)] : [a];
};

/** An NSE share: not an index and not a future. */
export const isShare = (a: Inst) => a.market.toLowerCase() === "nse" && !(a.symbol.toUpperCase() in INDICES) && !parseFuture(a.symbol.toUpperCase());

/** Database filter for lock and look rows, whose series is market/symbol/timeframe. */
export const seriesFilters = (a: Inst) => twins(a).map((t) => ({ series: { startsWith: `${t.market}/${t.symbol}${t.dated ? "" : "/"}` } }));

/** Database filter for ledger rows, whose dataset names a market and a symbol. */
export const datasetFilters = (a: Inst) => twins(a).map((t) => ({
  AND: [{ dataset: { path: ["market"], equals: t.market } }, { dataset: { path: ["symbol"], ...(t.dated ? { string_starts_with: t.symbol } : { equals: t.symbol }) } }],
}));
