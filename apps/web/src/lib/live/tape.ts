import "server-only";
import { recentSessions } from "./recent";
import { usDay, usInstrument } from "./usLive";

/** One instrument on the desk's tape. `late` says how old the price is by design, in words. */
export type TapeItem = { name: string; price: number | null; change: number | null; at: number | null; late: string; href: string };

const IST = 330 * 60_000;
const day = (at: number) => new Date(at + IST).toISOString().slice(0, 10);

async function india(userId: string, code: string, name: string): Promise<TapeItem> {
  const href = `/app/markets?at=${encodeURIComponent(`india:${code}`)}`;
  const rows = await recentSessions(userId, code);
  if (!rows?.length) return { name, price: null, change: null, at: null, late: "log in to ICICI", href };
  const last = rows.at(-1)!, before = rows.filter((r) => day(r.at) !== day(last.at)).at(-1);
  return { name, price: last.close, change: before ? (last.close / before.close - 1) * 100 : null, at: last.at, late: `close ${day(last.at).slice(5)}`, href };
}

async function us(symbol: string, name: string, late: number): Promise<TapeItem> {
  const href = `/app/markets?at=${encodeURIComponent(`us:${symbol}`)}`;
  try {
    const q = await usDay(usInstrument("futures", symbol)!);
    return { name, price: q.price, change: q.previous ? (q.price / q.previous - 1) * 100 : null, at: q.at, late: `${late} min late`, href };
  } catch { return { name, price: null, change: null, at: null, late: "no answer", href }; }
}

async function btc(): Promise<TapeItem> {
  const href = `/app/markets?at=${encodeURIComponent("crypto:BTC")}`;
  try {
    const res = await fetch("https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD", { signal: AbortSignal.timeout(8000), next: { revalidate: 10 } });
    const j = (await res.json()) as { price?: string; price_percentage_change_24h?: string };
    const price = Number(j.price), change = Number(j.price_percentage_change_24h);
    return { name: "BTC", price: price > 0 ? price : null, change: Number.isFinite(change) ? change : null, at: Date.now(), late: "24 h change", href };
  } catch { return { name: "BTC", price: null, change: null, at: null, late: "no answer", href }; }
}

/** The tape: India indices from ICICI, CME futures from Yahoo, Bitcoin from Coinbase. A source that fails shows as such. */
export async function readTape(userId: string): Promise<TapeItem[]> {
  return Promise.all([
    india(userId, "NIFTY", "NIFTY"), india(userId, "CNXBAN", "BANKNIFTY"), india(userId, "BSESEN", "SENSEX"),
    us("NQ", "NQ", 10), us("ES", "ES", 10), us("GC", "GOLD", 30), btc(),
  ]);
}
