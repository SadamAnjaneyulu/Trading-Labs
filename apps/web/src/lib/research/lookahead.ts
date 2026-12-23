/**
 * Look ahead truncation test for AI written strategy code. Pure, so it is unit tested directly.
 *
 * The code is run on the full window and again on the same bars cut before a session. Code that only
 * uses past bars makes exactly the same trades before the cut either way. A trade that appears, vanishes
 * or changes its P&L before the cut means the code read bars it could not have seen at the time.
 *
 * Only trades that exit strictly before the last bar of the cut data are compared: a position still open
 * at the cut, or closed by the code at the end of the data, may differ for honest reasons.
 */
import type { FutureTest } from "@/lib/codeRunner";


export type TradePair = [string, number];
export type CutResult = { cut: string; last_ts: string | null; trades: TradePair[]; error?: string };
export type CutComparison = {
  cut: string;
  last_ts: string | null;
  compared_full: number;
  compared_cut: number;
  only_in_full: number;
  only_in_cut: number;
  examples: string[];
  error?: string;
};

/** Evenly spaced cut sessions: the session dates at i/(k+1) of the way through, for i = 1..k. */
export function pickCuts(sessionDates: string[], k: number): string[] {
  const uniq = [...new Set(sessionDates.filter(Boolean))].sort();
  if (uniq.length < 2 * (k + 1)) return [];
  const out: string[] = [];
  for (let i = 1; i <= k; i++) out.push(uniq[Math.floor((uniq.length * i) / (k + 1))]);
  return [...new Set(out)];
}

const ms = (t: string) => Date.parse(t);
const key = (t: TradePair) => {
  const m = ms(t[0]);
  return `${Number.isNaN(m) ? t[0] : m}|${Math.round(t[1] * 1e6) / 1e6}`;
};

function counts(trades: TradePair[]): Map<string, number> {
  const c = new Map<string, number>();
  for (const t of trades) c.set(key(t), (c.get(key(t)) ?? 0) + 1);
  return c;
}

export function compareCut(full: TradePair[], cut: CutResult, maxExamples = 5): CutComparison {
  const base = { cut: cut.cut, last_ts: cut.last_ts, compared_full: 0, compared_cut: 0, only_in_full: 0, only_in_cut: 0, examples: [] as string[] };
  if (cut.error) return { ...base, error: cut.error };
  if (!cut.last_ts) return base;
  const limit = ms(cut.last_ts);
  const before = (t: TradePair) => {
    const m = ms(t[0]);
    return Number.isNaN(m) || m < limit;
  };
  const a = full.filter(before);
  const b = cut.trades.filter(before);
  const ca = counts(a);
  const cb = counts(b);
  const examples: string[] = [];
  let onlyFull = 0;
  let onlyCut = 0;
  for (const [k, n] of ca) {
    const d = n - (cb.get(k) ?? 0);
    if (d > 0) {
      onlyFull += d;
      if (examples.length < maxExamples) examples.push(`trade exiting ${a.find((t) => key(t) === k)?.[0]} is only in the full run`);
    }
  }
  for (const [k, n] of cb) {
    const d = n - (ca.get(k) ?? 0);
    if (d > 0) {
      onlyCut += d;
      if (examples.length < maxExamples) examples.push(`trade exiting ${b.find((t) => key(t) === k)?.[0]} is only in the cut run`);
    }
  }
  return { ...base, compared_full: a.length, compared_cut: b.length, only_in_full: onlyFull, only_in_cut: onlyCut, examples };
}

/** True when every cut ran and matched the full run exactly before the cut. */
export const lookaheadPassed = (c: CutComparison[]) => c.length > 0 && c.every((x) => !x.error && x.only_in_full === 0 && x.only_in_cut === 0);

/**
 * Cutting at a session start cannot see a peek inside a day, so later prices are also changed after some entries and
 * exits. `ok` only when that test ran and nothing already decided moved.
 */
export function withinDay(f: FutureTest | undefined, trades: number): { ok: boolean; text: string } {
  const head = "Look ahead test inside the day";
  if (!trades) return { ok: true, text: `${head}: no trades to test.` };
  if (f?.two_way)
    return { ok: false, text: `${head}: FAIL. ${f.two_way} of the trades tested win whether later prices jump or collapse${f.first ? `, first at ${f.first}` : ""}. Their side was picked with prices not known at the fill.` };
  if (f?.entry_bar)
    return { ok: false, text: `${head}: FAIL. An entry uses the entry bar's own high, low, close or volume, which are not known when it fills at that bar's open. Decide from the bars before it and enter at the next bar's open.` };
  if (f?.changed)
    return { ok: false, text: `${head}: FAIL. Changing later bars changed ${f.changed} of ${f.compared} trades already made${f.first ? `, first at ${f.first}` : ""}. The code reads bars later in the day.` };
  if (!f?.probes) return { ok: false, text: `${head}: did not run. The code failed or ran too long on changed prices; use numpy arrays or fewer bars.` };
  return { ok: true, text: `${head}: trades already made stayed the same when later bars were changed, at ${f.probes} points.` };
}
