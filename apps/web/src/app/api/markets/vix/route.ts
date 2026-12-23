import { marketsRoute } from "@/lib/live/marketsRoute";
import { engine } from "@/lib/engine";
import { z } from "zod";

export const maxDuration = 120;

export const GET = marketsRoute(z.coerce.number().int().min(21).max(21), "horizon", (b, horizon) => engine.vixRealised({ ...b, horizon }));
