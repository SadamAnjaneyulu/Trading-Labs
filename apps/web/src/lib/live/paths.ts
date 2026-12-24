/** Projections from the price now, using finished daily closes only as inputs. Nothing here scores them. */

export type GarchFit = { omega: number; alpha: number; beta: number; persistence: number; mu: number; next_var: number };

const MIN_MOVES = 60, BLOCK = 5;

/**
 * The usual (one standard deviation) move of each of the next `n` sessions if today closes `move` from yesterday.
 * `fit.next_var` is today's variance, so today's move turns it into tomorrow's.
 */
export function usualAhead(fit: GarchFit, move: number, n: number): number[] {
  const first = fit.omega + fit.alpha * (move - fit.mu) ** 2 + fit.beta * fit.next_var;
  const long = fit.omega / (1 - fit.persistence);
  return Array.from({ length: n }, (_, k) => Math.sqrt(long + (first - long) * fit.persistence ** k));
}

/** A small seeded generator, so the paths stay put while only the price moves. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Paths of log moves from today's price, drawn from real past days five in a row, so calm and wild spells stay
 * together. The past drift is taken out: they show how far, not which way. Empty with too few days.
 */
export function pastPaths(closes: number[], days: number, paths: number, seed: number): number[][] {
  const moves = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  if (moves.length < MIN_MOVES) return [];
  const mean = moves.reduce((s, m) => s + m, 0) / moves.length;
  const next = random(seed);
  return Array.from({ length: paths }, () => {
    let at = 0, from = 0;
    return Array.from({ length: days }, (_, k) => {
      if (k % BLOCK === 0) from = Math.floor(next() * (moves.length - BLOCK + 1));
      at += moves[from + (k % BLOCK)] - mean;
      return at;
    });
  });
}

/** The log move on day `day` (from 0) below which each share of the paths falls. */
export function spread(paths: number[][], day: number, shares: number[]): number[] {
  const at = paths.map((p) => p[day]).sort((a, b) => a - b);
  return shares.map((q) => at[Math.min(at.length - 1, Math.floor(q * at.length))]);
}
