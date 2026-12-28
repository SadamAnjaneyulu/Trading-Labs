import "server-only";
import { recentSessions } from "./recent";
import { yahooDay } from "./usLive";

/** One instrument on the desk's tape. `late` says how old the price is, in words. */
export type TapeItem = { name: string; price: number | null; change: number | null; at: number | null; late: string; href: string };

const MINUTE = 60_000, IST = 330 * MINUTE;
const stamp = (at: number) => new Date(at + IST).toISOString();
const link = (at: string) => `/app/markets?at=${encodeURIComponent(at)}`;

/** Desk name, Yahoo ticker, the Markets page it opens, and ICICI's code for the India indices. */
const YAHOO = [
  ["NIFTY", "^NSEI", "india:NIFTY", "NIFTY"], ["BANKNIFTY", "^NSEBANK", "india:CNXBAN", "CNXBAN"],
  ["SENSEX", "^BSESN", "india:BSESEN", "BSESEN"],
  ["NDX", "^NDX", "us:NDX"], ["SPX", "^GSPC", "us:SPX"], ["GOLD", "GC=F", "us:GC"],
] as const;

/** Read from the price's own time, so a delayed or shut market never shows as live. */
function age(at: number, now: number): string {
  const minutes = (now - at) / MINUTE;
  if (minutes <= 2) return "live";
  if (minutes <= 45) return `${Math.round(minutes)} min late`;
  return `as of ${stamp(at).slice(5, 10)} ${stamp(at).slice(11, 16)} IST`;
}

async function yahoo(name: string, ticker: string, href: string): Promise<TapeItem> {
  try {
    const q = await yahooDay(ticker, name);
    return { name, price: q.price, change: q.previous ? (q.price / q.previous - 1) * 100 : null, at: q.at, late: age(q.at, Date.now()), href };
  } catch { return { name, price: null, change: null, at: null, late: "no answer", href }; }
}

/** The last finished session from the viewer's own ICICI login. */
async function broker(userId: string, name: string, code: string, href: string): Promise<TapeItem> {
  const rows = await recentSessions(userId, code);
  if (!rows?.length) return { name, price: null, change: null, at: null, late: "log in to ICICI", href };
  const last = rows.at(-1)!, day = stamp(last.at).slice(0, 10), before = rows.filter((r) => stamp(r.at).slice(0, 10) !== day).at(-1);
  return { name, price: last.close, change: before ? (last.close / before.close - 1) * 100 : null, at: last.at, late: `close ${day.slice(5)}`, href };
}

async function btc(): Promise<TapeItem> {
  const href = link("crypto:BTC");
  try {
    const res = await fetch("https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD", { signal: AbortSignal.timeout(8000), next: { revalidate: 10 } });
    const j = (await res.json()) as { price?: string; price_percentage_change_24h?: string };
    const price = Number(j.price), change = Number(j.price_percentage_change_24h);
    return { name: "BTC", price: price > 0 ? price : null, change: Number.isFinite(change) ? change : null, at: Date.now(), late: "24 h change", href };
  } catch { return { name: "BTC", price: null, change: null, at: null, late: "no answer", href }; }
}

/**
 * The tape: indices and gold from Yahoo, Bitcoin from Coinbase, no broker login needed. A source that fails shows as such.
 * Yahoo's free data is for personal use, so only an admin gets it; others see India from their own ICICI login.
 */
export async function readTape(userId: string, admin: boolean): Promise<TapeItem[]> {
  return Promise.all([
    ...YAHOO.map(([name, ticker, at, code]) => admin ? yahoo(name, ticker, link(at))
      : code ? broker(userId, name, code, link(at))
      : Promise.resolve({ name, price: null, change: null, at: null, late: "admins only", href: link(at) })),
    btc(),
  ]);
}
