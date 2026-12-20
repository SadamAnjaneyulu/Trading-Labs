/**
 * Out of sample lock rules. Pure, unit tested.
 *
 * A lock date L on a series splits it for good: sessions before L are open to discovery, sessions from L on
 * are the locked out of sample window. Discovery (no is_end) must end before L. Validation must put its
 * in sample end before L, so the in sample never contains locked data; its out of sample columns then read
 * the locked window, and every read is counted as before.
 */
export type LockCheck = { ok: true } | { ok: false; message: string };

const dayBefore = (d: string) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
};

export function checkLock(lockStart: string | null, a: { end?: string; is_end?: string }, series: string): LockCheck {
  if (!lockStart) return { ok: true };
  const last = dayBefore(lockStart);
  if (a.is_end) {
    if (a.is_end >= lockStart)
      return { ok: false, message: `${series} has its out of sample window locked from ${lockStart}. Set is_end on or before ${last}, so the in sample has no locked data.` };
    return { ok: true };
  }
  const end = a.end?.slice(0, 10);
  if (!end || end >= lockStart)
    return { ok: false, message: `${series} has its out of sample window locked from ${lockStart}. Discovery runs must set end on or before ${last}. To read the locked window, validate with is_end on or before ${last}.` };
  return { ok: true };
}
