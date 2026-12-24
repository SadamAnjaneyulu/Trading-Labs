import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { sessionDay } from "@/lib/live/session";
import { HELD_FROM, HELD_TO, MARKS } from "@/lib/live/similar";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 120;

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

const points = z.coerce.number().min(-100_000).max(100_000);
const asked = z.object({
  mark: z.coerce.number().int().min(0).max(MARKS - 1),
  unit: z.enum(["pct", "points", "usual"]),
  match: z.enum(["since_open", "last15", "from_prev"]),
  gap: points, move: points,
  prev: z.coerce.number().positive().max(1_000_000).optional(),
  gap_lo: points.optional(), gap_hi: points.optional(), move_lo: points.optional(), move_hi: points.optional(),
}).strict();

const range = (lo?: number, hi?: number): [number, number] | undefined => (lo === undefined || hi === undefined ? undefined : [lo, hi]);

/**
 * Past Nifty days like the case asked about, and what followed. It reads stored days before today only, and leaves out
 * the days kept unseen for the final exam (from the user's own lock if that starts sooner).
 */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see past days." }, 401);
  const input = asked.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!input.success) return reply({ error: "Check the numbers you typed." }, 400);
  const { prev, gap_lo, gap_hi, move_lo, move_hi, ...q } = input.data;
  const today = sessionDay(Date.now(), true);
  try {
    const locked = await lockStart(userId, { market: "nse", symbol: "NIFTY" });
    const data = await withEngineSlot(userId, () => engine.similar({
      ...q, today, held_from: locked && locked < HELD_FROM ? locked : HELD_FROM, held_to: HELD_TO,
      prev_close: prev, gap_band: range(gap_lo, gap_hi), move_band: range(move_lo, move_hi),
    }), Date.now() + 8000);
    return reply(data);
  } catch (e) {
    return reply({ error: e instanceof EngineError ? e.message : "Past days could not be read just now. Try again." }, 502);
  }
}
