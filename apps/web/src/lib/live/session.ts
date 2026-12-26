import { BINANCE_ASSETS } from "./binanceOptions";
import type { SessionBar } from "./sessionBars";
import type { AnalyzedSlice } from "./types";

export const indices = [
  ["NIFTY", "Nifty 50", "NIFTY"], ["CNXBAN", "Bank Nifty", "BANKNIFTY"],
  ["BSESEN", "Sensex", "SENSEX"], ["NIFFIN", "Fin Nifty", "FINNIFTY"],
  ["NIFNEX", "Nifty Next 50", "NIFTYNXT50"], ["NIFSEL", "Midcap Select", "MIDCPNIFTY"],
  ["NIF150", "Nifty India FPI 150", "NIF150"], ["BANKEX", "Bankex", "BANKEX"],
  ["BSEFOC", "BSE Focused IT", "BSEFOC"],
] as const;
export const bseCodes = new Set(["BSESEN", "BANKEX", "BSEFOC"]);
export const usFutures = ["cme","cbot","comex","nymex","ice_us","cfe"];
export const usEquities = ["nyse","nasdaq","amex","arca","iex","us","us_equities","cboe"];

export const venues = [["india", "India"], ["crypto", "Crypto"], ["us", "US · stored"]] as const;
/** Live US indices: desk code, name, Yahoo Finance symbol. */
export const usIndices = [
  ["SPX", "S&P 500", "^GSPC"], ["NDX", "Nasdaq 100", "^NDX"], ["DJI", "Dow Jones", "^DJI"],
  ["RUT", "Russell 2000", "^RUT"], ["VIX", "Cboe VIX", "^VIX"],
] as const;
/** Live US shares and ETFs shown by default; any listed ticker can be typed. */
export const usStocks = [
  ["SPY", "SPY · S&P 500 ETF"], ["QQQ", "QQQ · Nasdaq 100 ETF"], ["DIA", "DIA · Dow ETF"], ["IWM", "IWM · Russell 2000 ETF"],
  ["GLD", "GLD · Gold ETF"], ["AAPL", "Apple"], ["MSFT", "Microsoft"], ["NVDA", "Nvidia"], ["AMZN", "Amazon"], ["TSLA", "Tesla"],
] as const;
/** CME Group futures from Yahoo: desk code, name, Yahoo symbol, minutes late. CME and CBOT are 10 minutes late on Yahoo, COMEX 30. */
export const usFuturesLive = [
  ["ES", "ES · E-mini S&P 500", "ES=F", 10], ["MES", "MES · Micro S&P 500", "MES=F", 10],
  ["NQ", "NQ · E-mini Nasdaq 100", "NQ=F", 10], ["MNQ", "MNQ · Micro Nasdaq 100", "MNQ=F", 10],
  ["YM", "YM · E-mini Dow", "YM=F", 10], ["MYM", "MYM · Micro Dow", "MYM=F", 10],
  ["RTY", "RTY · E-mini Russell 2000", "RTY=F", 10], ["M2K", "M2K · Micro Russell 2000", "M2K=F", 10],
  ["GC", "GC · Gold", "GC=F", 30], ["MGC", "MGC · Micro Gold", "MGC=F", 30],
] as const;
/** Minutes a live US price is late by design: the futures' exchange delay on Yahoo, else none. */
export const usLate = (product: string, symbol: string): number => product === "futures" ? usFuturesLive.find(([c]) => c === symbol)?.[3] ?? 0 : 0;
/** The three live US products. Anything else under venue "us" is a stored series. */
export const usLive = ["index", "stock", "futures"] as const;
export type UsLive = typeof usLive[number];
export const isUsLive = (product: string | null | undefined): product is UsLive => usLive.includes(product as UsLive);
export const usTicker = /^[A-Z]{1,5}(\.[A-Z]{1,2})?$/;
export const products = {
  india: [["options", "Index options"], ["cash", "Index"], ["future", "Index futures"], ["stock", "Stocks"]],
  crypto: [["options", "Options"], ["spot", "Spot"], ["perp", "Perpetuals"], ["future", "Dated futures"]],
  us: [["future", "Futures"], ["cash", "Equities"]],
};
/** ICICI short code, name and the exchange symbol the stored bars use. */
export const stocks = [
  ["RELIND", "Reliance", "RELIANCE"], ["TCS", "TCS", "TCS"], ["HDFBAN", "HDFC Bank", "HDFCBANK"],
  ["INFTEC", "Infosys", "INFY"], ["ICIBAN", "ICICI Bank", "ICICIBANK"], ["STABAN", "SBI", "SBIN"],
] as const;
const cryptoNames = ["Bitcoin", "Ethereum", "Solana", "BNB", "XRP", "Dogecoin"];

/** The instruments offered for a market and product, as [code, label]. */
export function instruments(venue: Venue, product: string): (readonly [string, string])[] {
  if (venue === "crypto") return BINANCE_ASSETS.map((s, i) => [s, `${s} · ${cryptoNames[i]}`] as const);
  return (product === "stock" ? stocks : indices).map((row) => [row[0], row[1]] as const);
}

/** What `SessionPanel` needs for an India or crypto instrument. `expiry` is for dated futures. */
export function sessionInput(venue: "india" | "crypto", product: string, symbol: string, expiry = "") {
  const india = venue === "india", stock = product === "stock", options = product === "options";
  const query = new URLSearchParams({ venue, product: options ? (india ? "cash" : "spot") : stock ? "cash" : product, symbol });
  if (product === "future") query.set("expiry", expiry);
  const index = indices.find(([v]) => v === symbol);
  const cashSymbol = stocks.find(([v]) => v === symbol)?.[2];
  const profile = product === "future" ? "" : stock
    ? cashSymbol ? new URLSearchParams({ market: "nse", symbol: cashSymbol }).toString() : ""
    : india ? index ? new URLSearchParams({ market: bseCodes.has(symbol) ? "bse" : "nse", symbol: index[2] }).toString() : ""
    : new URLSearchParams({ market: product === "perp" ? "binance-perp" : "binance", symbol: symbol + "USDT" }).toString();
  const unit = india ? "" : product === "future" ? " · USD" : product === "perp" ? " · USDT perp" : " · USDT spot";
  const name = (instruments(venue, product).find(([v]) => v === symbol)?.[1] ?? symbol) + unit;
  return { query: query.toString(), profile, name };
}

export type Profile = {
  first: string; last: string; sessions: number;
  points: { low: number; high: number; rv50: number; coverage: number | null }[];
};
export type Venue = "india" | "crypto" | "us";
export const minute = 60_000;

export function clock(at: number, venue: Venue) {
  return new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit",
    timeZone: venue === "india" ? "Asia/Kolkata" : venue === "us" ? "America/New_York" : "UTC",
  });
}

export function sessionDay(at: number, india: boolean) {
  return new Date(at + (india ? 330 * minute : 0)).toISOString().slice(0, 10);
}

/** All-day realized movement and a rolling 30-minute directional efficiency.
 * Include the first open, never the overnight jump. Do not bridge missing bars. */
export function readSession(bars: SessionBar[], venue: Venue) {
  if (!bars.length) return null;
  const first = bars[0], last = bars[bars.length - 1];
  const expected = venue === "india" ? "09:15" : venue === "us" ? "09:30" : "00:00";
  const gap = clock(first.at, venue) !== expected || bars.some((b, i) => i && b.at !== bars[i - 1].at + minute);
  const log = bars.map((b, i) => Math.log(b.close / (bars[i - 1]?.close ?? first.open)));
  const rv = Math.sqrt(log.reduce((sum, x) => sum + x * x, 0));
  const recent = log.slice(-30);
  const change = recent.reduce((sum, x) => sum + x, 0);
  const travel = recent.reduce((sum, x) => sum + Math.abs(x), 0);
  const efficiency = travel ? Math.abs(change) / travel : 0;
  const regime = gap ? "Missing bars" : bars.length < 15 ? "Opening" : !travel ? "No movement"
    : efficiency >= .5 ? change > 0 ? "Trending up" : "Trending down" : efficiency <= .2 ? "Range-like" : "Mixed";
  const open = bars.slice(0, 15);
  const hi = Math.max(...open.map(b => b.high)), lo = Math.min(...open.map(b => b.low));
  const location = last.close > hi ? "above" : last.close < lo ? "below" : "inside";
  const explanation = gap ? "Some minutes are missing. The chart leaves gaps and the session read is suspended."
    : bars.length < 15 ? `Waiting for the first 15 completed minutes. ${15 - bars.length} to go.`
    : !travel ? "Prices have not changed. Check liquidity before interpreting the range."
    : `Price is ${location} the opening 15-minute range. ${(100 * efficiency).toFixed(0)}% of the last ${recent.length} minutes’ total movement remained after reversals. ` +
      (efficiency >= .5 ? "A directional move can punish short volatility." : efficiency <= .2 ? "Reversals dominated. A breakout can still hurt a short straddle." : "The recent path has no clear direction.");
  return { last, gap, regime, explanation, rv, efficiency, hi, lo, change: last.close / first.open - 1 };
}

/** The two 25 delta volatilities and the skew between them, as prices. Never a view on direction. */
export function smileNote(slice: AnalyzedSlice) {
  const now = slice.skew;
  if (!now) return "Skew needs prices on both sides out to 25 delta. These quotes do not reach that far.";
  const vol = (v: number) => `${(100 * v).toFixed(1)}%`;
  const share = (v: number) => `${(100 * v).toFixed(0)}%`;
  const at = (strike: number) => Math.round(strike).toLocaleString("en-IN");
  const was = slice.skew_prev;
  return `At this expiry the 25 delta put (near ${at(now.put_strike)}) has ${vol(now.put)} volatility and the 25 delta call ` +
    `(near ${at(now.call_strike)}) has ${vol(now.call)}. Skew, put minus call as a share of at the money volatility, is ${share(now.skew)}` +
    `${was ? `; at the previous close it was ${share(was.skew)}` : ""}. It is what protection costs, not a forecast of direction.`;
}

export function surfaceNote(slices: AnalyzedSlice[]) {
  const valid = slices.filter(s => s.atm_iv != null && s.forward_strikes >= 2).sort((a,b) => a.T - b.T);
  if (valid.length < 2) return "Compare expiries once two have reliable near-the-money quotes.";
  const a = valid[0], b = valid.at(-1)!;
  const diff = (a.atm_iv! - b.atm_iv!) * 100;
  return `Near the money, ${a.expiry.slice(0,10)} IV is ${(100*a.atm_iv!).toFixed(1)}% versus ${(100*b.atm_iv!).toFixed(1)}% on ${b.expiry.slice(0,10)}. ` +
    (Math.abs(diff) < .1 ? "The two expiries price similar annualized volatility."
      : diff > 0 ? "The near expiry carries more annualized volatility. Check the calendar for an event before expiry."
      : "The later expiry carries more annualized volatility. This says little about today’s direction.");
}
