import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { storedDays } from "@/lib/live/sessionBars";
import { sessionDay } from "@/lib/live/session";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 60;

/** Calendar days read back: enough for the 40 past sessions the live simulation keeps, with holidays. */
const DAYS = 75;
const query = z.object({
  market: z.enum(["nse", "bse"]),
  symbol: z.string().regex(/^[A-Z0-9._-]{1,64}$/),
  tf: z.enum(["1", "5", "15", "30", "60"]),
}).strict();
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** Stored past sessions of an Indian index, for the live simulation to learn from. Nothing on or after a held back day. */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to read stored sessions." }, 401);
  const input = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!input.success) return reply({ error: "Choose an Indian index and a bar size." }, 400);
  const { market, symbol, tf } = input.data;
  const locked = await lockStart(userId, { market, symbol });
  const before = [locked, sessionDay(Date.now(), true)].filter((d): d is string => !!d).sort()[0];
  try {
    return reply(await withEngineSlot(userId, () => storedDays(market, symbol, Number(tf), before, DAYS, (q) => engine.lakeBars(q)), Date.now() + 8000));
  } catch (e) {
    return reply({ error: e instanceof EngineError ? e.message : "Stored sessions could not be read." }, 502);
  }
}
