import "server-only";
import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { engine, EngineError } from "@/lib/engine";
import { licensedRefusal, usLiveRefusal } from "@/lib/licensed";
import { TIMEFRAMES } from "@/lib/live/candles";
import { historyBars, SessionBarsError, sessionInstrument, storedHistory } from "@/lib/live/sessionBars";
import { UsFeedError, usHistoryBars } from "@/lib/live/usLive";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

export const maxDuration = 60;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Past bars for the chart. `tf` is in minutes; `tail=1` asks crypto for only the newest bars. */
export async function GET(req: Request) {
  const session = await auth(), userId = session?.user?.id;
  if (!userId) return reply({ error: "Sign in to view past bars." }, 401);
  const params = new URL(req.url).searchParams;
  const tf = Number(params.get("tf")), tail = params.get("tail") === "1";
  const instrument = sessionInstrument(params);
  if (!instrument || !(TIMEFRAMES as readonly number[]).includes(tf)) return reply({ error: "Choose an instrument and a timeframe." }, 400);
  try {
    if (instrument.venue === "us" && !("market" in instrument)) {
      const refused = usLiveRefusal(session.user?.email);
      if (refused) return reply({ error: refused }, 403);
      return reply(await usHistoryBars(instrument, tf));
    }
    if (instrument.venue === "us") {
      const refused = licensedRefusal(instrument.market, session.user?.email);
      if (refused) return reply({ error: refused }, 403);
      const lockedFrom = await lockStart(userId, instrument);
      if (lockedFrom && instrument.date >= lockedFrom) {
        return reply({ error: `${instrument.symbol} has its out of sample window locked from ${lockedFrom}. Choose an earlier session.` }, 403);
      }
      return reply(await storedHistory(instrument, tf, (query) => withEngineSlot(userId, () => engine.lakeBars(query))));
    }
    const login = instrument.venue === "india" ? await breezeLive(userId) : undefined;
    return reply(await historyBars(instrument, tf, login ?? undefined, tail ? 3 : 1000));
  } catch (error) {
    if (error instanceof UsFeedError) return reply({ error: error.message }, 502);
    if (error instanceof SessionBarsError) {
      return error.login ? reply({ error: error.message, login: true }, 401) : reply({ error: error.message }, 502);
    }
    if (error instanceof EngineError) return reply({ error: "The stored past bars could not be loaded." }, 502);
    return reply({ error: "The past bars request failed." }, 502);
  }
}
