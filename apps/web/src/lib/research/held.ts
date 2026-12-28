/**
 * The held back days the chat agent's loaders must leave out, from the user's locks. A lock counts for every name the
 * same prices are stored under and for the instruments that move with it, as for every other tool. Pure.
 */
import { INDICES } from "@/lib/holdings";
import { ALL_SHARES_SERIES, sameMove, twins } from "./underlying";

export type Held = { market: string; symbol: string; start: string; dated?: boolean; but_not?: string[] };

export function heldSeries(locks: { series: string; oosStart: Date }[]): Held[] {
  const out = new Map<string, Held>();
  const add = (h: Held) => {
    const key = `${h.market}/${h.symbol}/${h.dated ? 1 : 0}`;
    const had = out.get(key);
    if (!had || h.start < had.start) out.set(key, h);
  };
  for (const l of locks) {
    const start = l.oosStart.toISOString().slice(0, 10);
    if (l.series.startsWith(ALL_SHARES_SERIES)) {
      add({ market: "nse", symbol: "*", start, but_not: Object.keys(INDICES) });
      continue;
    }
    const [market, symbol] = l.series.split("/");
    if (!market || !symbol) continue;
    for (const inst of sameMove({ market, symbol }))
      for (const t of twins(inst)) add({ market: t.market, symbol: t.symbol, start, ...(t.dated ? { dated: true } : {}) });
  }
  return [...out.values()];
}
