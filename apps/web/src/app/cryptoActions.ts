"use server";

import { auth } from "@/auth";
import type { OrderBookStudy } from "@/lib/engine";
import { toolError } from "@/lib/research/errors";
import { runTool } from "@/lib/research/tools";
import type { Result } from "./actions";

/** The same study the agent can run, so the lock, the ledger and the limits are the same. */
export async function studyOrderBook(input: { symbol: string; start: string; end: string }): Promise<Result<OrderBookStudy>> {
  const session = await auth();
  if (!session?.user?.id) return { ok: false, error: "Sign in again." };
  try {
    const r = await runTool({ userId: session.user.id, via: "app" }, "order_book_study", input);
    return { ok: true, data: r.data as OrderBookStudy };
  } catch (e) {
    return { ok: false, error: toolError(e as Error).message };
  }
}
