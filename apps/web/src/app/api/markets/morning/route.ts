import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { niftyRecent } from "@/lib/live/recent";
import { keep } from "@/lib/live/record";
import { sessionDay } from "@/lib/live/session";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 120;

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The 9:15 card for Nifty. Today's forecast needs the newest days as inputs, so unlike the other past session reads
 * it does not stop at a held back window. It fits and counts only on days before that window: the engine gets the
 * window's start as `frozen_before`, so the held back days can still test the forecast later.
 */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see the card." }, 401);
  const input = z.object({ open: z.coerce.number().positive().max(1_000_000) }).strict().safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!input.success) return reply({ error: "Enter today's Nifty open." }, 400);
  const today = sessionDay(Date.now(), true);
  const locked = await lockStart(userId, { market: "nse", symbol: "NIFTY" });
  const held = locked && locked < today ? locked : null;
  try {
    const recent = await niftyRecent(userId);
    const data = await withEngineSlot(userId, () => engine.morning({ today, frozen_before: held ?? today, open: input.data.open, recent }), Date.now() + 8000);
    keep(userId, { kind: "morning", data }, held ?? today);
    return reply({ ...data, locked_from: held });
  } catch (e) {
    return reply({ error: e instanceof EngineError ? e.message : "The card could not be worked out just now. Try again." }, 502);
  }
}
