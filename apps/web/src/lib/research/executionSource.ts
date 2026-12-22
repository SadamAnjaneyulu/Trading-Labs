/**
 * Execution settings arrive with the request, often from a model. A lot size the desk knows is checked
 * before a test runs, and each run keeps where every setting came from. Pure.
 */
import { baseCostFor } from "@/lib/baseCosts";

export type SavedExecution = {
  pointValue?: number | null; costPerContract?: number | null; slippagePoints?: number | null;
  contracts?: number | null; capital?: number | null; intrabar?: string | null;
};

const FIELDS = [
  ["point_value", "pointValue"], ["contracts", "contracts"], ["cost_per_contract", "costPerContract"],
  ["slippage_points", "slippagePoints"], ["intrabar", "intrabar"], ["capital", "capital"],
] as const;

export type SettingSource = "saved instrument" | "published base cost" | "published exchange fee" | "published Indian charges" | "given in the request" | "default" | "no published cost, so before costs";

export function checkExecution(symbol: string, sent: Record<string, unknown>, saved: SavedExecution | null): { error: string } | { sources: Record<string, SettingSource> } {
  const published = baseCostFor(symbol);
  const known = saved?.pointValue ?? published?.pointValue;
  if (known != null && typeof sent.point_value === "number" && sent.point_value !== known) {
    const own = saved?.pointValue != null;
    return {
      error: `${symbol.toUpperCase()} point value is ${known} (${own ? "your saved instrument" : "published base cost"}). You sent ${sent.point_value}. Use ${known}, or ${own ? "change the instrument" : "save an instrument with your own value"} on the Data page.`,
    };
  }
  const base: SavedExecution = published ?? {};
  const sources: Record<string, SettingSource> = {};
  for (const [field, key] of FIELDS) {
    if (sent[field] === undefined) continue;
    sources[field] = saved?.[key] === sent[field] ? "saved instrument" : base[key] === sent[field] ? "published base cost" : "given in the request";
  }
  return { sources };
}
