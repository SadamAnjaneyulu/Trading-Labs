import type { Quote, Slice } from "./types";

export type ChainSummary = {
  calls: number; puts: number;
  /** Strikes holding the most open contracts, busiest first. */
  callStrikes: { strike: number; oi: number }[];
  putStrikes: { strike: number; oi: number }[];
  /** The strike where the call and put cost the most alike, and the two together: the move priced to expiry. */
  atm?: { strike: number; straddle: number };
};

const mid = (q?: Quote) => (q?.bid && q.ask && q.ask >= q.bid ? (q.bid + q.ask) / 2 : q?.ltp || undefined);

/** Plain totals from one expiry's quotes. Nothing is modelled. */
export function summarize(slice: Slice): ChainSummary {
  const strikes = new Map<number, { C?: Quote; P?: Quote }>();
  for (const q of slice.quotes) strikes.set(q.strike, { ...strikes.get(q.strike), [q.right]: q });
  let calls = 0, puts = 0, gap = Infinity;
  let atm: ChainSummary["atm"];
  const callStrikes: ChainSummary["callStrikes"] = [], putStrikes: ChainSummary["putStrikes"] = [];
  for (const [strike, { C, P }] of strikes) {
    if (C?.oi) { calls += C.oi; callStrikes.push({ strike, oi: C.oi }); }
    if (P?.oi) { puts += P.oi; putStrikes.push({ strike, oi: P.oi }); }
    const call = mid(C), put = mid(P);
    if (call && put && Math.abs(call - put) < gap) { gap = Math.abs(call - put); atm = { strike, straddle: call + put }; }
  }
  const top = (list: ChainSummary["callStrikes"]) => list.sort((a, b) => b.oi - a.oi).slice(0, 3);
  return { calls, puts, callStrikes: top(callStrikes), putStrikes: top(putStrikes), atm };
}
