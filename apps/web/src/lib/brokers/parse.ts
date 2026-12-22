/** Small readers for broker replies, which mix numbers, numeric strings, nulls and blanks. */
import type { Holding } from "./types";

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

