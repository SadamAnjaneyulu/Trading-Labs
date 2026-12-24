import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { EngineError } from "@/lib/engine";
import { niftyRecent } from "@/lib/live/recent";
import { keep, type Shown } from "@/lib/live/record";
import { SessionBarsError, type SessionBar, sessionBars } from "@/lib/live/sessionBars";
import { sessionDay } from "@/lib/live/session";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export type TodayBars = { today: string; frozen_before: string; bars: SessionBar[]; recent?: Awaited<ReturnType<typeof niftyRecent>> };

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** Sends the engine today's Nifty bars from ICICI. Held back days are inputs only, as on the 9:15 card. */
export async function todayRead<K extends Exclude<Shown["kind"], "morning">>(
  kind: K, send: (b: TodayBars) => Promise<Extract<Shown, { kind: K }>["data"]>, noBars: string,
) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see the reading." }, 401);
  const today = sessionDay(Date.now(), true);
  try {
    const login = await breezeLive(userId);
    const { bars } = await sessionBars({ venue: "india", product: "cash", symbol: "NIFTY" }, login ?? undefined);
    // Outside a session the last one comes back instead: that is not today.
    const now = bars.filter((b) => sessionDay(b.at, true) === today);
    if (!now.length) return reply({ error: noBars }, 409);
    const locked = await lockStart(userId, { market: "nse", symbol: "NIFTY" });
    const held = locked && locked < today ? locked : null;
    const recent = await niftyRecent(userId);
    const prices = now.map(({ at, open, high, low, close }) => ({ at, open, high, low, close }));
    const data = await withEngineSlot(userId, () => send({ today, frozen_before: held ?? today, bars: prices, recent }), Date.now() + 8000);
    keep(userId, { kind, data } as Shown, held ?? today);
    return reply({ ...data, locked_from: held });
  } catch (e) {
    if (e instanceof SessionBarsError) return e.login ? reply({ error: e.message, login: true }, 401) : reply({ error: e.message }, 502);
    return reply({ error: e instanceof EngineError ? e.message : "The reading could not be worked out just now." }, 502);
  }
}
