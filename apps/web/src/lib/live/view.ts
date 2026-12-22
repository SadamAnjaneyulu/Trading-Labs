/** Numbers the live page reads off an analysis. Pure. */
import type { Analysis, AnalyzedSlice, Row } from "./types";

/** The row whose strike is closest to the forward. */
export function atTheMoney(slice: AnalyzedSlice): Row | undefined {
  return slice.rows.reduce<Row | undefined>((best, row) =>
    !best || Math.abs(row.strike - slice.forward) < Math.abs(best.strike - slice.forward) ? row : best, undefined);
}

/** Bid size less ask size over both, summed over the calls or puts that show a book. */
export function sideImbalance(slice: AnalyzedSlice, side: "call" | "put"): { value: number | null; strikes: number } {
  let bids = 0, asks = 0, strikes = 0;
  for (const row of slice.rows) {
    const q = row[side];
    if (!q || q.bid_size === undefined || q.ask_size === undefined) continue;
    bids += q.bid_size;
    asks += q.ask_size;
    strikes++;
  }
  return { value: bids + asks > 0 ? (bids - asks) / (bids + asks) : null, strikes };
}

/** How well the model sits on this expiry, and which quotes are further from it than half their spread. */
export function mispricings(slice: AnalyzedSlice) {
  const judged = slice.rows.filter((r) => r.model?.mispricing != null);
  const beyond = judged.filter((r) => r.model!.beyond_spread)
    .sort((a, b) => Math.abs(b.model!.iv_points ?? 0) - Math.abs(a.model!.iv_points ?? 0));
  return { judged: judged.length, beyond };
}

/** Too many quotes off the line means the line is wrong, not the quotes. */
export function modelTrust(analysis: Analysis, slice: AnalyzedSlice): { ok: boolean; why: string } {
  if (!analysis.heston) return { ok: false, why: analysis.heston_skipped ?? "Heston has not been fitted." };
  const { judged, beyond } = mispricings(slice);
  if (judged < 3 || slice.forward_strikes < 2 || slice.fitted === false)
    return { ok: false, why: "Too few comparable quotes or forward pairs on this expiry to assess gaps." };
  if (beyond.length > judged / 3)
    return { ok: false, why: `Heston falls outside the bid and ask on ${beyond.length} of ${judged} strikes. Treat this as a poor fit, not mispricing.` };
  if (analysis.heston.at_bound.length) return {ok: false, why: "The Heston fit reached a parameter limit. Gap signals are suspended."};
  return { ok: true, why: `${judged - beyond.length} of ${judged} quotes sit within half their spread of the fitted line.` };
}

/** Expiries by strikes, implied volatility in percent, for the surface. Only strikes with two or more expiries. */
export function surface(analysis: Analysis) {
  const count = new Map<number, number>();
  for (const s of analysis.slices) for (const r of s.rows) if (r.iv != null) count.set(r.strike, (count.get(r.strike) ?? 0) + 1);
  const atm = analysis.slices[0]?.forward ?? 0;
  const x = [...count].filter(([, n]) => n >= Math.min(2, analysis.slices.length)).map(([k]) => k)
    .sort((a, b) => Math.abs(a - atm) - Math.abs(b - atm)).slice(0, 15).sort((a, b) => a - b);
  const y = analysis.slices.map((s) => Math.round(s.T * 365 * 100) / 100);
  const z = analysis.slices.map((s) => x.map((k) => {
    const iv = s.rows.find((r) => r.strike === k)?.iv;
    return iv == null ? null : iv * 100;
  }));
  return x.length >= 2 && y.length >= 2 ? { x, y, z } : null;
}
