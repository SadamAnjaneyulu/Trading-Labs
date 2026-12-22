import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";

/** Longer than a Vercel function can live, so a turn is only taken over from a call that has died. */
const HELD_FOR = "6 minutes";

/**
 * One test at a time per instrument. Two chats testing the same instrument side by side would both count the same
 * earlier tries, and the first two could each set their own split. The second waits its turn until `until`.
 */
export async function inTurn<T>(userId: string, instrument: string, until: number, fn: () => Promise<T>, busy: () => Error, pauseMs = 1500): Promise<T> {
  const key = `${userId}:${instrument}`, token = randomUUID();
  for (;;) {
    const got = await db.$queryRaw<{ key: string }[]>`
      INSERT INTO "TestTurn" (key, token, until) VALUES (${key}, ${token}, now() + ${HELD_FOR}::interval)
      ON CONFLICT (key) DO UPDATE SET token = EXCLUDED.token, until = EXCLUDED.until WHERE "TestTurn".until < now()
      RETURNING key`;
    if (got.length) break;
    if (Date.now() >= until) throw busy();
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  try {
    return await fn();
  } finally {
    await db.testTurn.deleteMany({ where: { key, token } }).catch(() => null);
  }
}
