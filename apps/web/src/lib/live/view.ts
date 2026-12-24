/** Numbers the live page reads off an analysis. Pure. */
import type { Analysis, AnalyzedSlice, Chain, Forecast, Quote, Row, Side } from "./types";

const contract = (q: Quote) => `${q.strike}${q.right}`;

/** The last picture with the quotes that have changed since. */
export function mergeChain(chain: Chain, delta: Chain): Chain {
  const changed = new Map(delta.slices.map((s) => [s.expiry, new Map(s.quotes.map((q) => [contract(q), q]))]));
  const slices = chain.slices.map((s) => {
    const by = changed.get(s.expiry);
    if (!by) return s;
    changed.delete(s.expiry);
    const quotes = s.quotes.map((q) => {
      const next = by.get(contract(q));
      by.delete(contract(q));
      return next ?? q;
    });
    return { ...s, quotes: [...quotes, ...by.values()] };
  });
  return { at: delta.at, slices: [...slices, ...delta.slices.filter((s) => changed.has(s.expiry))] };
}

/** Mid and book imbalance, worked out as the engine does (options.py `_side`), with the quote they come from. */
function priced(q: Quote, before: Side | null): Side {
  const bids = q.depth?.reduce((sum, level) => sum + level[1], 0) ?? 0;
  const asks = q.depth?.reduce((sum, level) => sum + level[3], 0) ?? 0;
  const book = bids + asks > 0;
  const top = q.bid_size !== undefined && q.ask_size !== undefined ? q.bid_size + q.ask_size : 0;
  return {
    ...before, iv: before?.iv ?? null,
    bid: q.bid, ask: q.ask, bid_size: q.bid_size, ask_size: q.ask_size,
    ltp: q.ltp ?? before?.ltp, oi: q.oi ?? before?.oi,
    oi_change: q.oi_change ?? before?.oi_change, prev: q.prev ?? before?.prev, volume: q.volume ?? before?.volume,
    mid: q.bid && q.ask && q.ask >= q.bid ? (q.bid + q.ask) / 2 : null,
    imbalance: book ? (bids - asks) / (bids + asks) : top > 0 ? (q.bid_size! - q.ask_size!) / top : null,
    levels: book ? q.depth!.length : top > 0 ? 1 : undefined,
  };
}

/**
 * An analysed expiry with the newest quotes laid over it, so prices move as they arrive while IV, Greeks
 * and the model wait for their next run.
 */
export function withQuotes(slice: AnalyzedSlice, quotes: Quote[]): AnalyzedSlice {
  const by = new Map(quotes.map((q) => [contract(q), q]));
  return {
    ...slice,
    rows: slice.rows.map((row) => {
      const call = by.get(`${row.strike}C`), put = by.get(`${row.strike}P`);
      return call || put ? { ...row, call: call ? priced(call, row.call) : row.call, put: put ? priced(put, row.put) : row.put } : row;
    }),
  };
}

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

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** A quote is flagged only when its miss is over this many times the curve's typical miss. */
const FLAG_TIMES = 3;

/**
 * The quotes a line was judged on, its typical (median) miss against the typical half bid ask gap, and the quotes that
 * stand apart from it: outside their own half gap and, for the fair curve, also well past the typical miss.
 */
export function mispricings(slice: AnalyzedSlice, line: "fair" | "model" = "fair") {
  const judged = slice.rows.filter((r) => r[line]?.mispricing != null);
  const typical = median(judged.map((r) => Math.abs(r[line]!.mispricing!)));
  const half = median(judged.map((r) => r[line]!.half_spread ?? NaN));
  const beyond = judged.filter((r) => r[line]!.beyond_spread && (line === "model" || Math.abs(r[line]!.mispricing!) > FLAG_TIMES * typical))
    .sort((a, b) => Math.abs(b[line]!.iv_points ?? 0) - Math.abs(a[line]!.iv_points ?? 0));
  return { judged: judged.length, typical, half, beyond };
}

const TOO_FEW = "Too few comparable quotes or forward pairs on this expiry to assess gaps.";

/** May gaps from the fair curve be shown? A curve that usually misses by more than half the bid ask gap is wrong, not the quotes. */
export function curveTrust(slice: AnalyzedSlice): { ok: boolean; why: string } {
  if (!slice.curve) return { ok: false, why: "No fair curve for this expiry: it needs twelve two sided quotes and two call and put pairs." };
  const { judged, typical, half, beyond } = mispricings(slice);
  if (judged < 3 || slice.forward_strikes < 2) return { ok: false, why: TOO_FEW };
  const shown = (v: number) => String(Number(v.toPrecision(2)));
  if (!(typical <= half))
    return { ok: false, why: `The fair curve typically misses a quote by ${shown(typical)}, more than half the typical bid ask gap (${shown(half)}). Treat this as a poor fit, not mispricing.` };
  return { ok: true, why: `The fair curve typically misses a quote by ${shown(typical)}, within half the typical bid ask gap (${shown(half)}). ${beyond.length} of ${judged} strikes stand apart from it.` };
}

/** May Monte Carlo use the fitted Heston parameters? At most a third of quotes outside their spread, and no parameter at its limit. */
export function hestonTrust(analysis: Analysis, slice: AnalyzedSlice): { ok: boolean; why: string } {
  if (!analysis.heston) return { ok: false, why: analysis.heston_skipped ?? "Heston has not been fitted." };
  const { judged, beyond } = mispricings(slice, "model");
  if (judged < 3 || slice.forward_strikes < 2 || slice.fitted === false) return { ok: false, why: TOO_FEW };
  if (beyond.length > judged / 3)
    return { ok: false, why: `Monte Carlo leaves Heston out: it falls outside the bid and ask on ${beyond.length} of ${judged} strikes.` };
  if (analysis.heston.at_bound.length) return { ok: false, why: "Monte Carlo leaves Heston out: the fit reached a parameter limit." };
  return { ok: true, why: `Monte Carlo uses these values: ${judged - beyond.length} of ${judged} quotes sit within half their spread of them.` };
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

/** What `LiveOptions` can show, with the label each has in the monitor. "Day" also shows without a chain. */
export const VIEWS = {
  Day: "Day view", Pricing: "Option chain", Volatility: "Volatility surface",
  Garch: "GARCH", MonteCarlo: "Monte Carlo", Depth: "Order book", Positioning: "Positioning",
} as const;
export type View = keyof typeof VIEWS;

/** Intraday and swing trading use the near expiries. Options further out are left off the surface. */
export const NEAR_DAYS = 45;

/** The expiries within NEAR_DAYS of `now`, soonest first, and at least the first `min` of them. */
export function nearExpiries(expiries: string[], min: number, now = Date.now()): string[] {
  const sorted = [...expiries].sort((a, b) => Date.parse(a) - Date.parse(b));
  return sorted.filter((e, i) => i < min || Date.parse(e) - now <= NEAR_DAYS * 86_400_000);
}

/** A move of one and two standard deviations around `level`, for an annual volatility held for `years`. */
export function moveRange(level: number, vol: number, years: number) {
  const sigma = vol * Math.sqrt(years);
  return {
    sigma,
    one: [level * Math.exp(-sigma), level * Math.exp(sigma)] as const,
    two: [level * Math.exp(-2 * sigma), level * Math.exp(2 * sigma)] as const,
  };
}

/** What the gap between the option market's volatility and the GARCH one means, in plain words. */
export function garchNote(forecast: Forecast, atmIv: number | null): string {
  const own = (100 * forecast.vol_to_expiry).toFixed(1);
  if (atmIv == null) return `Past daily closes point to about ${own}% a year until expiry. There is no near the money option IV to compare it with.`;
  const gap = 100 * (atmIv - forecast.vol_to_expiry);
  const both = `Options price ${(100 * atmIv).toFixed(1)}% a year until expiry. Past daily closes point to ${own}%. `;
  return both + (Math.abs(gap) < 1 ? "The two are close."
    : `Options are ${gap > 0 ? "dearer" : "cheaper"} than the price history by ${Math.abs(gap).toFixed(1)} points. A gap like this can come from an event ahead, so it is not a trade by itself.`);
}

/** Books summed over the strikes on screen. */
export function depthNote(calls: number | null | undefined, puts: number | null | undefined): string {
  const side = (name: string, v: number | null | undefined) => v == null ? `${name} show no sizes yet`
    : Math.abs(v) < 0.1 ? `${name} are about balanced` : `${name} show more size ${v > 0 ? "bid than offered" : "offered than bid"}`;
  const text = `${side("calls", calls)} and ${side("puts", puts)}.`;
  return "Right now " + text + " Orders can be pulled at any moment, and this has not been tested as a signal.";
}
