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

/** Compare quoted wings at roughly equal log distance. Never infer direction from IV. */
export function smileNote(slice: AnalyzedSlice) {
  const candidates = slice.rows.filter(r => r.iv != null && r.iv > 0).map(r => ({
    k: r.strike, iv: r.iv!, distance: Math.log(r.strike / slice.forward),
  }));
  const target = Math.max(.005, (slice.atm_iv ?? 0) * Math.sqrt(slice.T));
  const pairs = candidates.filter(r => r.distance < -.001).flatMap(put =>
    candidates.filter(r => r.distance > .001 && Math.abs(put.distance + r.distance) <= .2 * r.distance)
      .map(call => ({ put, call, score: Math.abs(put.distance + target) + Math.abs(call.distance - target) })));
  const pair = pairs.sort((a, b) => a.score - b.score)[0];
  if (!pair) return "A skew comparison needs quoted puts and calls at similar distances from the forward.";
  const diff = (pair.put.iv - pair.call.iv) * 100;
  return Math.abs(diff) < .1 ? "Matched put and call wings are within 0.1 volatility points of each other."
    : `At strikes ${pair.put.k} and ${pair.call.k}, ${diff > 0 ? "put" : "call"} IV is ${Math.abs(diff).toFixed(2)} points higher. Traders are pricing more ${diff > 0 ? "downside" : "upside"} risk. This alone cannot predict direction.`;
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
