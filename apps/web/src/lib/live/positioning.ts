/**
 * What open interest and option prices say about today's positions. Pure.
 *
 * Every contract has a buyer and a seller, so "selling" and "buying" say which side pushed the price: open
 * interest says whether contracts were opened or closed, and the change in the strike's implied volatility says
 * who was in more of a hurry. Volatility is read instead of the premium, because a premium also moves with the
 * index: a call gets cheaper on a falling day with nobody writing it.
 */
import type { AnalyzedSlice, Row, Side } from "./types";

/** A quarter of a volatility point. A smaller move is not read either way. */
export const IV_MOVE = 0.0025;
export const NEAR = 0.01;

export type Action = "written" | "bought" | "writers_out" | "buyers_out" | "unclear";
export const ACTION: Record<Action, string> = {
  written: "New selling (writing)", bought: "New buying", writers_out: "Sellers closing", buyers_out: "Buyers closing", unclear: "Not clear",
};
export type Right = "call" | "put";
export type Change = { strike: number; right: Right; oi: number; change: number; action: Action | null; vol: number | null };
export type Level = { strike: number; oi: number; change: number | null; away: number };

/** The strike's volatility change, read on its out of the money side, where the quote is tightest. */
export function volChange(row: Row): number | null {
  const side = row[row.otm === "C" ? "call" : "put"];
  return side?.iv != null && side.iv_prev != null ? side.iv - side.iv_prev : null;
}

export function action(side: Side | null, vol: number | null): Action | null {
  if (side?.oi_change == null || side.oi_change === 0 || vol == null) return null;
  if (Math.abs(vol) < IV_MOVE) return "unclear";
  if (side.oi_change > 0) return vol < 0 ? "written" : "bought";
  return vol > 0 ? "writers_out" : "buyers_out";
}

/** The largest changes in open interest, both sides together. */
export function changes(slice: AnalyzedSlice, count = 8): Change[] {
  return slice.rows.flatMap((row) => (["call", "put"] as const).flatMap((right) => {
    const side = row[right];
    if (!side?.oi_change) return [];
    const vol = volChange(row);
    return [{ strike: row.strike, right, oi: side.oi ?? 0, change: side.oi_change, action: action(side, vol), vol }];
  })).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, count);
}

/** Most open calls at or above the price, and most open puts at or below it. */
export function levels(slice: AnalyzedSlice, right: Right, count = 3): Level[] {
  const F = slice.forward;
  return slice.rows
    .filter((r) => (right === "call" ? r.strike >= F : r.strike <= F) && (r[right]?.oi ?? 0) > 0)
    .map((r) => ({ strike: r.strike, oi: r[right]!.oi!, change: r[right]!.oi_change ?? null, away: r.strike / F - 1 }))
    .sort((a, b) => b.oi - a.oi).slice(0, count);
}

/**
 * Each strike's share of all gamma times open interest on this expiry: how much a hedger of those contracts has
 * to trade when the price moves. Call and put gamma are the same at a strike, so the out of the money one serves both.
 */
export function gammaShare(slice: AnalyzedSlice): { strike: number; share: number }[] {
  const weight = slice.rows.map((r) => {
    const gamma = r[r.otm === "C" ? "call" : "put"]?.gamma ?? 0;
    return { strike: r.strike, w: gamma * ((r.call?.oi ?? 0) + (r.put?.oi ?? 0)) };
  });
  const total = weight.reduce((s, r) => s + r.w, 0);
  return total > 0 ? weight.map((r) => ({ strike: r.strike, share: r.w / total })) : [];
}

export const nearShare = (slice: AnalyzedSlice, shares: { strike: number; share: number }[]) =>
  shares.reduce((s, r) => s + (Math.abs(r.strike / slice.forward - 1) <= NEAR ? r.share : 0), 0);

/** Contracts added or closed since the last close, by side. Null when the feed sends no change. */
export function totals(slice: AnalyzedSlice): { call: number; put: number } | null {
  let seen = false;
  const sum = { call: 0, put: 0 };
  for (const row of slice.rows) for (const right of ["call", "put"] as const) {
    const change = row[right]?.oi_change;
    if (change != null) { sum[right] += change; seen = true; }
  }
  return seen ? sum : null;
}
