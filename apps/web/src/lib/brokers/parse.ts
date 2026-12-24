/** Small readers for broker replies, which mix numbers, numeric strings, nulls and blanks. */
import type { Holding, Order } from "./types";

export type Fields = Record<string, unknown>;

export const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};
export const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);
export const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

export function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
export const qty = (value: unknown): number => num(value) ?? 0;
/** A price of zero means the broker does not know it. */
export function price(value: unknown): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

export const gain = (quantity: number, average: number | null, last: number | null) =>
  average === null || last === null ? null : (last - average) * quantity;

export function holding(symbol: string, exchange: string, quantity: number, average: number | null, last: number | null, product = ""): Holding {
  return { symbol, exchange, product, quantity, average, last, pnl: gain(quantity, average, last) };
}


const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A broker's order time as "YYYY-MM-DD HH:MM:SS" in Indian time. Text it cannot read is passed through. */
export function stamp(value: unknown): string {
  const raw = text(value).trim();
  // A time that names its zone is moved to India; one that does not is already Indian time.
  if (/\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/.test(raw)) {
    const at = new Date(raw);
    if (!Number.isNaN(at.getTime())) return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 19).replace("T", " ");
  }
  const iso = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(:\d\d)?/.exec(raw);
  if (iso) return `${iso[1]} ${iso[2]}${iso[3] ?? ":00"}`;
  const named = /^(\d\d)-([A-Za-z]{3})-(\d{4}) (\d\d:\d\d)(:\d\d)?/.exec(raw);
  const month = named ? MONTHS.indexOf(named[2].toLowerCase()) + 1 : 0;
  if (named && month) return `${named[3]}-${String(month).padStart(2, "0")}-${named[1]} ${named[4]}${named[5] ?? ":00"}`;
  return raw;
}

type RawOrder = Omit<Order, "side" | "status" | "at" | "note"> & { side: unknown; status: unknown; at: unknown; note?: unknown };

/** One order in the site's shape. A broker's remark is kept only where the order did not go through. */
export function order({ side, status, at, note, ...rest }: RawOrder): Order {
  const word = text(status).replace(/_/g, " ").trim().toLowerCase();
  const s = text(side).trim().toLowerCase();
  return {
    ...rest,
    side: s.startsWith("b") ? "Buy" : s.startsWith("s") ? "Sell" : "",
    status: word ? word[0].toUpperCase() + word.slice(1) : "",
    at: stamp(at),
    note: /reject|cancel|fail/.test(word) ? text(note).slice(0, 200) : "",
  };
}

/** Newest first. */
export const newest = (orders: Order[]) => [...orders].sort((a, b) => b.at.localeCompare(a.at));
