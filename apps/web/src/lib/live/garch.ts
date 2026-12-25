/** Reading the engine's GARCH view of one instrument. Every size is in percent. Pure. */
export type GarchView = {
  first: string; last: string; close: number; year: number; dates: string[]; returns: number[]; sigma: number[];
  mean: number; flat: number; next: number; har: number | null; slot_share: number;
  slots: { minutes: number; from: string[]; to: string[]; moves: (number | null)[][] };
  fit: { omega: number; alpha: number; beta: number; persistence: number; long_run: number; half_life: number };
  ahead: number[]; band: number; loss: number;
  checked: { days: number; garch_outside: number; flat_outside: number; garch_loss: number; flat_loss: number } | null;
  locked_from: string | null;
};

export const PERIODS = [["3", "3 months"], ["6", "6 months"], ["12", "1 year"], ["0", "All days"]] as const;

/** The first day inside the last `months` months. 0 keeps every day. */
export function firstShown(dates: string[], months: number): number {
  if (!months || !dates.length) return 0;
  const from = new Date(dates[dates.length - 1] + "T00:00:00Z");
  from.setUTCMonth(from.getUTCMonth() - months);
  const text = from.toISOString().slice(0, 10), k = dates.findIndex((d) => d > text);
  return Math.max(0, k);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const day = (iso: string) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;

/** Marks at the first day of each month, thinned to about `most`. */
export function monthTicks(dates: string[], most = 7): { k: number; text: string }[] {
  const all = dates.flatMap((d, k) => (k && d.slice(0, 7) !== dates[k - 1].slice(0, 7) ? [{ k, text: MONTHS[+d.slice(5, 7) - 1] + (d.slice(5, 7) === "01" ? ` ${d.slice(0, 4)}` : "") }] : []));
  const every = Math.max(1, Math.ceil(all.length / most));
  return all.filter((_, i) => (all.length - 1 - i) % every === 0);
}

/** The forecast for the day after a move of `move` percent, then its way back to the long run level. */
export function afterMove(v: Pick<GarchView, "fit" | "next" | "mean">, move: number, days: number): number[] {
  const { omega, alpha, beta, persistence } = v.fit, long = omega / (1 - persistence);
  const h = omega + alpha * (move - v.mean) ** 2 + beta * v.next ** 2;
  return [v.next, ...Array.from({ length: Math.max(0, days - 1) }, (_, k) => Math.sqrt(long + (h - long) * persistence ** k))];
}

/** The next session's usual move for sizing risk: HAR first, GARCH beside it, and which way volatility leans. */
export function garchHeadline(v: GarchView): string {
  const high = v.next > v.flat, later = v.ahead[Math.min(20, v.ahead.length - 1)] - v.next;
  const lean = Math.abs(later) < 0.05 * v.next ? "and is expected to stay about there" : later > 0 ? "and is expected to rise back towards normal" : "and is expected to fade";
  const usual = v.har != null ? `Usual move next session: ±${v.har.toFixed(2)}% by HAR, ±${v.next.toFixed(2)}% by GARCH.` : `Usual move next session: ±${v.next.toFixed(2)}% by GARCH.`;
  return `${usual} Volatility is ${high ? "high" : "calm"} for this instrument ${lean}. For sizing risk, not direction.`;
}

/** The share of simulated paths beyond `price`, read from 101 evenly spaced quantiles. */
export function shareAbove(quantiles: number[], price: number): number {
  const n = quantiles.length - 1;
  if (price <= quantiles[0]) return 1;
  if (price >= quantiles[n]) return 0;
  const k = quantiles.findIndex((q) => q > price), a = quantiles[k - 1], b = quantiles[k];
  return 1 - (k - 1 + (price - a) / (b - a || 1)) / n;
}
