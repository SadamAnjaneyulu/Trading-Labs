import "server-only";
import { db } from "@/lib/db";
import { EngineError } from "@/lib/engine";

/** A strategy's stored trade list as `ts,pnl[,mae,mfe]` lines for the engine: Trade rows, else the legacy text. */
export async function storedTradesCsv(userId: string, strategyId: string): Promise<{ csv: string | null; daysPerYear: number }> {
  const s = await db.strategy.findFirst({ where: { id: strategyId, userId }, select: { tradesCsv: true, daysPerYear: true } });
  if (!s) return { csv: null, daysPerYear: 252 };
  const rows = await db.trade.findMany({ where: { strategyId }, orderBy: [{ day: "asc" }, { secs: "asc" }, { seq: "asc" }], select: { tsText: true, pnl: true, mae: true, mfe: true } });
  if (rows.length) {
    const ex = rows.every((r) => r.mae != null && r.mfe != null);
    return { csv: rows.map((r) => (ex ? `${r.tsText},${r.pnl},${r.mae},${r.mfe}` : `${r.tsText},${r.pnl}`)).join("\n"), daysPerYear: s.daysPerYear };
  }
  return { csv: s.tradesCsv, daysPerYear: s.daysPerYear };
}

export function checkDeskSize(input: unknown) {
  if (Buffer.byteLength(JSON.stringify(input)) > 4_400_000)
    throw new EngineError("Trade lists exceed the hosted engine request limit. Use shorter histories or fewer strategies.");
}
