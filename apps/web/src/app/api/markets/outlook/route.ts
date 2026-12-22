import { marketsRoute } from "@/lib/live/marketsRoute";
import { engine } from "@/lib/engine";
import { z } from "zod";

export const maxDuration = 120;

export const GET = marketsRoute(z.coerce.number().int().min(1).max(63), "days", (b, days) => engine.outlook({ ...b, days }));
