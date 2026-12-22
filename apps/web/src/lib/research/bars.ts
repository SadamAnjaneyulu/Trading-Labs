/** Bars for AI written code: read from the engine, written as the CSV the sandbox scripts read. */
import { engine, EngineError, type BarsResult } from "@/lib/engine";
import { CODE_BARS } from "./idea";

export type Slot = <T>(fn: () => Promise<T>) => Promise<T>;

/** Bars from the engine's column layout to the CSV the sandbox harness reads. */
export function barsToCsv(b: BarsResult): string {
  const c = b.columns;
  const cols = ["ts", "session_date", "open", "high", "low", "close", "volume"];
  const lines = [cols.join(",")];
  for (let i = 0; i < b.rows; i++) lines.push(cols.map((k) => String(c[k]?.[i] ?? "")).join(","));
  return lines.join("\n");
}

export async function codeBars(slot: Slot, a: { market: string; symbol: string; timeframe: string; start?: string; end?: string; resample_minutes?: number; hours?: string }) {
  const bars = await slot(() =>
    engine.lakeBars({ market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: a.start, end: a.end, limit: CODE_BARS, resample_minutes: a.resample_minutes, hours: a.hours }),
  );
  if (!bars.rows) throw new EngineError("No bars for that market, symbol, timeframe and date range.");
  if (bars.truncated) throw new EngineError(`More than ${CODE_BARS.toLocaleString("en-US")} bars; narrow the dates or resample.`);
  return bars;
}
