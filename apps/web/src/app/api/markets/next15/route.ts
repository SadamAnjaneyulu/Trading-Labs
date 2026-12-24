import { engine } from "@/lib/engine";
import { todayRead } from "@/lib/live/todayRead";

export const maxDuration = 120;

/** The chance Nifty ends higher 15 minutes from now, and how far it can move. */
export const GET = () => todayRead("next15", (b) => engine.next15(b), "Nifty has no bars for today yet. The first reading is at 9:30 IST.");
