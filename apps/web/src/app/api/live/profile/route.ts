import { z } from "zod";
import { auth } from "@/auth";
import { engine, EngineError } from "@/lib/engine";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";
import { sessionDay } from "@/lib/live/session";

export const maxDuration = 120;
const query = z.object({
  market: z.enum(["nse", "bse", "binance", "binance-perp"]),
  symbol: z.string().regex(/^[A-Z0-9._-]{1,64}$/),
}).strict();
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see historical ranges." }, 401);
  const input = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!input.success) return reply({ error: "Choose an index or crypto pair." }, 400);
  const {market, symbol} = input.data;
  const today = sessionDay(Date.now(), market === "nse" || market === "bse");
  const locked = await lockStart(userId, input.data);
  const before = locked && locked < today ? locked : today;
  try {
    return reply(await withEngineSlot(userId, () => engine.sessionProfile({market, symbol, before}), Date.now() + 8000));
  } catch (e) {
    return reply({error: e instanceof EngineError ? e.message : "Historical ranges are temporarily unavailable."}, 502);
  }
}
