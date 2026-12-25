import { z } from "zod";
import { isDrawing, type Drawing } from "./drawings";

/** What a saved layout holds: how the chart is set up, and the drawings of the instrument it was saved from. */
export const layoutData = z.object({
  tf: z.number().int().positive(),
  style: z.enum(["candles", "line"]),
  indicators: z.record(z.string().max(24), z.boolean()),
  overlays: z.record(z.string().max(24), z.boolean()),
  instrument: z.string().max(80),
  drawings: z.array(z.custom<Drawing>(isDrawing)).max(300),
}).strict();
export type LayoutData = z.infer<typeof layoutData>;
export type Layout = { name: string; data: LayoutData };

export const layoutName = z.string().trim().min(1).max(40);
export const MOST_LAYOUTS = 30;
