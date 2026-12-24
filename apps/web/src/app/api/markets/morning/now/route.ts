import { engine } from "@/lib/engine";
import { todayRead } from "@/lib/live/todayRead";

export const maxDuration = 120;

/** How much Nifty has left to move today. */
export const GET = () => todayRead("during", (b) => engine.intraday(b), "Nifty has no bars for today yet. The first reading is at 9:20 IST.");
