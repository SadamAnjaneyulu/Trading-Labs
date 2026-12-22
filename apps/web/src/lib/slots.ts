import "server-only";
import { db } from "@/lib/db";
import { EngineError } from "@/lib/engine";

/**
 * Engine calls are heavy, so each user may have at most two in flight. The count lives in Postgres,
 * so the limit holds across every serverless instance. A slot older than SLOT_TTL_MS is treated as
 * abandoned (an instance that died mid call), which keeps a crash from locking a user out.
 * With `until`, a call waits for a free slot up to that time instead of failing at once.
 */
const MAX_ENGINE_CALLS_PER_USER = 2;
const SLOT_TTL_MS = 6 * 60_000;

export async function withEngineSlot<T>(userId: string, fn: () => Promise<T>, until = 0): Promise<T> {
  let slot: { id: string };
  for (;;) {
    const since = new Date(Date.now() - SLOT_TTL_MS);
    await db.engineSlot.deleteMany({ where: { userId, createdAt: { lt: since } } });
    slot = await db.engineSlot.create({ data: { userId } });
    // Count after inserting: two racing calls can both see too many and both back off, never both pass.
    const live = await db.engineSlot.count({ where: { userId, createdAt: { gte: since } } });
    if (live <= MAX_ENGINE_CALLS_PER_USER) break;
    await db.engineSlot.delete({ where: { id: slot.id } }).catch(() => null);
    if (Date.now() >= until) throw new EngineError("Two runs are already in progress. Wait for one to finish.");
    // An uneven pause, so calls that backed off together do not meet again.
    await new Promise((r) => setTimeout(r, 1000 + Math.random() * 1500));
  }
  try {
    return await fn();
  } finally {
    await db.engineSlot.delete({ where: { id: slot.id } }).catch(() => null);
  }
}

