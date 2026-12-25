import { engine } from "@/lib/engine";
import { INDICES, todayRead } from "@/lib/live/todayRead";

export const maxDuration = 120;

/** Today's fixed 15 minute ranges of Nifty, Bank Nifty or Sensex. */
export function GET(req: Request) {
  const index = INDICES[new URL(req.url).searchParams.get("symbol") ?? "NIFTY"];
  if (!index) return Response.json({ error: "The 15 minute ranges are for Nifty, Bank Nifty and Sensex." }, { status: 400 });
  return todayRead(index, (b) => engine.blocks15({ symbol: index.symbol, ...b }),
    "No bars for today yet. The first ranges are there from 9:15 IST, once a minute has traded.");
}
