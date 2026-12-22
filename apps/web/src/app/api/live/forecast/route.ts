import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { withEngineSlot } from "@/lib/slots";
import { heston, stamp } from "@/lib/live/schema";

export const maxDuration = 60;

const Body = z.object({
  closes: z.array(z.number().positive().max(1e10)).min(2).max(5000), days_per_year: z.union([z.literal(252), z.literal(365)]),
  now: stamp, expiry: stamp, forward: z.number().positive().max(1e9), rate: z.number().min(-0.1).max(1),
  strikes: z.array(z.number().positive().max(1e9)).min(1).max(200), heston: heston.optional(),
});
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** GARCH volatility to expiry and Monte Carlo of where the underlying could finish. */
export async function POST(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in first." }, 401);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "That forecast request could not be read." }, 400);
  try {
    return reply(await withEngineSlot(userId, () => engine.optionsForecast(parsed.data), Date.now() + 10_000));
  } catch (e) {
    if (!(e instanceof EngineError)) console.error("options forecast failed", e);
    return reply({ error: e instanceof EngineError ? e.message : "The forecast failed." }, 502);
  }
}
