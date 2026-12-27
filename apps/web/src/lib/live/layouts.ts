import { z } from "zod";
import { isDrawing, type Drawing } from "./drawings";

export const CHART_STYLES = [["candles", "Candles"], ["hollow", "Hollow candles"], ["bars", "Bars"], ["line", "Line"], ["area", "Area"], ["heikin", "Heikin Ashi"]] as const;
export type ChartStyle = (typeof CHART_STYLES)[number][0];
export const styleNames = CHART_STYLES.map(([v]) => v) as [ChartStyle, ...ChartStyle[]];
export const SCALES = [["price", "Price"], ["log", "Log"], ["percent", "%"]] as const;
export type Scale = (typeof SCALES)[number][0];
/** How many charts are on screen at once. */
export const SPLITS = [1, 2, 4] as const;
export type Split = (typeof SPLITS)[number];

/** What a saved layout holds: how the chart is set up, and the drawings of the instrument it was saved from. */
export const layoutData = z.object({
  tf: z.number().int().positive(),
  style: z.enum(styleNames),
  indicators: z.record(z.string().max(24), z.boolean()),
  overlays: z.record(z.string().max(24), z.boolean()),
  instrument: z.string().max(80),
  drawings: z.array(z.custom<Drawing>(isDrawing)).max(300),
  // Added later, so a layout saved before them still opens.
  scale: z.enum(["price", "log", "percent"]).optional(),
  split: z.union([z.literal(1), z.literal(2), z.literal(4)]).optional(),
  tfs: z.array(z.number().int().positive()).max(3).optional(),
}).strict();
export type LayoutData = z.infer<typeof layoutData>;
export type Layout = { name: string; data: LayoutData };

export const layoutName = z.string().trim().min(1).max(40);
export const MOST_LAYOUTS = 30;
