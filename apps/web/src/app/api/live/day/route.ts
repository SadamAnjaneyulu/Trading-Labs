import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { engine, EngineError } from "@/lib/engine";
import { BreezeFeedError } from "@/lib/live/breeze";
import { dayInput } from "@/lib/live/day";
import { SessionBarsError } from "@/lib/live/sessionBars";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 60;

const Query = z.object({ code: z.string().regex(/^[A-Z0-9&-]{2,20}$/), rate: z.coerce.number().min(-10).max(100) });
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** GET ?code=NIFTY&rate=6.13: today's option readings at fixed times, or the last session's. */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in first." }, 401);
  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return reply({ error: "Choose an underlying." }, 400);
  try {
    const login = await breezeLive(userId);
    if (!login) return reply({ error: "Log in to ICICI on the Brokers page. The login lasts one day.", login: true }, 401);
    const { input, meta } = await dayInput(parsed.data.code, login);
    const read = await withEngineSlot(userId, () => engine.optionsDay({ ...input, rate: parsed.data.rate / 100 }));
    return reply({ ...read, ...meta });
  } catch (error) {
    if (error instanceof SessionBarsError) return reply({ error: error.message, login: error.login }, error.login ? 401 : 502);
    if (error instanceof BreezeFeedError || error instanceof EngineError) return reply({ error: error.message }, 502);
    console.error("day table failed", error);
    return reply({ error: "The day table could not be built." }, 502);
  }
}
