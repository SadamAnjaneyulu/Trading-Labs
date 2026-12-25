import { marketsRoute } from "@/lib/live/marketsRoute";
import { engine } from "@/lib/engine";
import { withRecent } from "@/lib/live/recent";
import { z } from "zod";

export const maxDuration = 120;

export const GET = marketsRoute(z.coerce.number().int().min(5).max(120), "ahead", (b, ahead) => engine.garch({ ...b, ahead }),
  withRecent);
