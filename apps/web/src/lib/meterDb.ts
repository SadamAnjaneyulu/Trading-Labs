import "server-only";
import type { Meter } from "./meter";
import { restFor, TEST_SHARE, waitFor } from "./meter";
import { db } from "./db";

/**
 * The meter kept in the database, shared by every chat and server. A database problem never stops a
 * question: the call goes ahead uncounted and the provider's own limit still applies.
 */
export function dbMeter(testCase?: string, onRow?: (id: number) => void): Meter {
  return {
    async reserve(provider, model, tokens) {
      try {
        const now = new Date();
        const rows = await db.agentCall.findMany({
          where: { provider, at: { gt: new Date(now.getTime() - 86_400_000) } },
          select: { at: true, outcome: true, tokensIn: true, tokensOut: true },
        });
        // A test the user asked for tries it all the same.
        const rest = testCase ? 0 : restFor(rows, now);
        if (rest > 0) return { wait: rest, busy: true };
        const wait = waitFor(rows, provider, tokens, now, testCase ? TEST_SHARE : 1);
        if (wait > 0) return { wait, kept: Boolean(testCase) && waitFor(rows, provider, tokens, now) < wait };
        const row = await db.agentCall.create({ data: { provider, model, tokensIn: tokens, estimated: true, testCase: testCase ?? null }, select: { id: true } });
        onRow?.(row.id);
        return {
          async done(result) {
            await db.agentCall.update({ where: { id: row.id }, data: result }).catch((e) => console.warn("[agent] call not recorded", e));
          },
        };
      } catch (e) {
        console.warn("[agent] meter unavailable", e);
        return { done: async () => {} };
      }
    },
  };
}
