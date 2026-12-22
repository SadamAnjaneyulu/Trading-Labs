/**
 * Out of sample lock rules. Pure, unit tested.
 *
 * A lock date L on a series splits it for good: sessions before L are open to discovery, sessions from L on
 * are the locked out of sample window. Discovery (no is_end) must end before L. Validation must put its
 * in sample end before L, so the in sample never contains locked data; its out of sample columns then read
 * the locked window, and every read is counted as before.
 */
export type LockCheck = { ok: true } | { ok: false; message: string };

export const dayBefore = (d: string) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
};

/** The end bound as epoch ms, read the way the engine reads it; null when missing or unreadable. */
export function endInstant(end?: string): number | null {
  const v = end?.trim();
  if (!v) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : /(Z|[+-]\d{2}(:?\d{2})?)$/i.test(v) ? v : `${v}Z`;
  const ms = Date.parse(iso.replace(" ", "T"));
  return Number.isNaN(ms) ? null : ms;
}

export function checkLock(lockStart: string | null, a: { end?: string; is_end?: string }, series: string): LockCheck {
  if (!lockStart) return { ok: true };
  const last = dayBefore(lockStart);
  if (a.is_end) {
    if (a.is_end >= lockStart)
      return { ok: false, message: `${series} has its out of sample window locked from ${lockStart}. Set the split date (is_end) to ${last} or earlier, so the in sample has no locked data.` };
    return { ok: true };
  }
  // The engine reads bars with ts before the end instant (a naive value is UTC). Compare instants, so an
  // offset cannot move the bound past the lock, and stop at midnight UTC of the day before the lock: an
  // evening session (CME opens at about 22:00 UTC) carries the next session date.
  const at = endInstant(a.end);
  if (at === null || at > Date.parse(`${last}T00:00:00Z`))
    return { ok: false, message: `${series} has its out of sample window locked from ${lockStart}. Discovery runs must set end on or before ${last}. To read the locked window, validate with is_end on or before ${last}.` };
  return { ok: true };
}
