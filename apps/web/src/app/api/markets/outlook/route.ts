import { marketsRoute } from "@/lib/live/marketsRoute";
import { engine } from "@/lib/engine";
import { breezeCode, recentSessions } from "@/lib/live/recent";
import { z } from "zod";

export const maxDuration = 120;

export const GET = marketsRoute(z.coerce.number().int().min(1).max(63), "days", (b, days) => engine.outlook({ ...b, days }),
  async (userId, { market, symbol }) => {
    if (market !== "nse" && market !== "bse") return {};
    const [recent, recent_vix] = await Promise.all([
      recentSessions(userId, breezeCode(symbol)), symbol === "NIFTY" ? recentSessions(userId, "INDVIX") : undefined,
    ]);
    return { recent, recent_vix };
  });
