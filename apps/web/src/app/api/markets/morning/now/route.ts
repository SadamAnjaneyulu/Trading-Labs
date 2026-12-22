import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { engine, EngineError } from "@/lib/engine";
import { SessionBarsError, sessionBars } from "@/lib/live/sessionBars";
import { sessionDay } from "@/lib/live/session";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 120;

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** How much Nifty has left to move today, from the bars ICICI has for today. Held back days are inputs only, as on the 9:15 card. */
export async function GET() {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see the reading." }, 401);
  const today = sessionDay(Date.now(), true);
  try {
    const login = await breezeLive(userId);
    const { bars } = await sessionBars({ venue: "india", product: "cash", symbol: "NIFTY" }, login ?? undefined);
    // Outside a session the last one comes back instead: that is not today.
    const now = bars.filter((b) => sessionDay(b.at, true) === today);
    if (!now.length) return reply({ error: "Nifty has no bars for today yet. The first reading is at 9:20 IST." }, 409);
    const locked = await lockStart(userId, { market: "nse", symbol: "NIFTY" });
    const held = locked && locked < today ? locked : null;
    const data = await withEngineSlot(userId, () => engine.intraday({ today, frozen_before: held ?? today, bars: now }), Date.now() + 8000);
    return reply({ ...data, locked_from: held });
  } catch (e) {
    if (e instanceof SessionBarsError) return e.login ? reply({ error: e.message, login: true }, 401) : reply({ error: e.message }, 502);
    return reply({ error: e instanceof EngineError ? e.message : "The reading could not be worked out just now." }, 502);
  }
}
