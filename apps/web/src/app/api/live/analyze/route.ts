import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { heston, slice, stamp } from "@/lib/live/schema";

export const maxDuration = 60;

const Body = z.object({
  now: stamp, rate: z.number().min(-0.1).max(1), slices: z.array(slice).min(1).max(6),
  heston: z.boolean(), start: heston.optional(), fit: z.array(stamp).max(6).optional(), prev_at: stamp.optional(),
});
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** IV, Greeks, imbalance and the Heston fit for one snapshot of a chain. The engine does the maths. */
export async function POST(req: Request) {
  if (!(await auth())?.user?.id) return reply({ error: "Sign in first." }, 401);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "That option chain could not be read." }, 400);
  try {
    return reply(await engine.optionsAnalyze(parsed.data));
  } catch (e) {
    if (!(e instanceof EngineError)) console.error("options analyze failed", e);
    return reply({ error: e instanceof EngineError ? e.message : "The calculation failed." }, 502);
  }
}
