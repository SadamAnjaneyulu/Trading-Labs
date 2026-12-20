import "server-only";
import { db } from "@/lib/db";
import { EngineError } from "@/lib/engine";

/**
 * Engine calls are heavy, so each user may have at most two in flight. The count lives in Postgres,
 * so the limit holds across every serverless instance. A slot older than SLOT_TTL_MS is treated as
 * abandoned (an instance that died mid call), which keeps a crash from locking a user out.
 */
const MAX_ENGINE_CALLS_PER_USER = 2;
const SLOT_TTL_MS = 6 * 60_000;

export async function withEngineSlot<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const since = new Date(Date.now() - SLOT_TTL_MS);
  await db.engineSlot.deleteMany({ where: { userId, createdAt: { lt: since } } });
  const slot = await db.engineSlot.create({ data: { userId } });
  // Count after inserting: two racing calls can both see too many and both back off, never both pass.
  const live = await db.engineSlot.count({ where: { userId, createdAt: { gte: since } } });
  if (live > MAX_ENGINE_CALLS_PER_USER) {
    await db.engineSlot.delete({ where: { id: slot.id } }).catch(() => null);
    throw new EngineError("Two runs are already in progress. Wait for one to finish.");
  }
  try {
    return await fn();
  } finally {
    await db.engineSlot.delete({ where: { id: slot.id } }).catch(() => null);
  }
}

