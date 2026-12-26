import "server-only";
import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { engine, EngineError } from "@/lib/engine";
import { licensedRefusal, usLiveRefusal } from "@/lib/licensed";
import { SessionBarsError, sessionBars, sessionInstrument, storedSessionBars } from "@/lib/live/sessionBars";
import { UsFeedError, usQuote, usSessionBars } from "@/lib/live/usLive";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 60;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Returns completed 1-minute OHLC bars in the current exchange session. */
export async function GET(req: Request) {
  const session = await auth(), userId = session?.user?.id;
  if (!userId) return reply({ error: "Sign in to view session bars." }, 401);
  const instrument = sessionInstrument(new URL(req.url).searchParams);
  if (!instrument) return reply({ error: "Choose a valid market, instrument and session date or contract expiry where required." }, 400);
  try {
    if (instrument.venue === "us" && !("market" in instrument)) {
      const refused = usLiveRefusal(session.user?.email);
      if (refused) return reply({ error: refused }, 403);
      // `quote=1` asks for the newest price only. It shares this route, as Hobby takes 12 functions a deployment.
      return reply(new URL(req.url).searchParams.get("quote") === "1" ? await usQuote(instrument) : await usSessionBars(instrument));
    }
    if (instrument.venue === "us") {
      const refused = licensedRefusal(instrument.market, session.user?.email);
      if (refused) return reply({ error: refused }, 403);
      const lockedFrom = await lockStart(userId, instrument);
      if (lockedFrom && instrument.date >= lockedFrom) {
        return reply({ error: `${instrument.symbol} has its out of sample window locked from ${lockedFrom}. Choose an earlier session.` }, 403);
      }
      return reply(await storedSessionBars(instrument, (query) => withEngineSlot(userId, () => engine.lakeBars(query))));
    }
    const login = instrument.venue === "india" ? await breezeLive(userId) : undefined;
    return reply(await sessionBars(instrument, login ?? undefined));
  } catch (error) {
    if (error instanceof UsFeedError) return reply({ error: error.message }, 502);
    if (error instanceof SessionBarsError) {
      return error.login ? reply({ error: error.message, login: true }, 401) : reply({ error: error.message }, 502);
    }
    if (error instanceof EngineError) return reply({ error: "The stored session bars could not be loaded." }, 502);
    return reply({ error: "The session bars request failed." }, 502);
  }
}
