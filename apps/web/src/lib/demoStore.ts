import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { db } from "./db";
import { demoKey, demoSeries } from "./demo";
import { engine } from "./engine";
import type { Book, BookState, Settings } from "./paper";
import { applyPaper } from "./paperStore";

export const demoStrategyId = (userId: string) => "c" + createHash("sha256").update("trading-labs/demo/v1/" + userId).digest("hex").slice(0, 24);

export function demoStrategy(userId: string) {
  return db.strategy.findFirst({
    where: { id: demoStrategyId(userId), userId },
    select: { id: true, _count: { select: { trades: true } }, forwardSnapshot: { select: { count: true } } },
  });
}

export async function demoCsv() {
  const compressed = await readFile(join(process.cwd(), "demo", "opening-range-v1.csv.gz"));
  return gunzipSync(compressed).toString("utf8");
}

export function demoForwardCsv() {
  return readFile(join(process.cwd(), "demo", "opening-range-v1-forward.csv"), "utf8");
}

export async function demoCoverage() {
  const { series } = await engine.lakeCoverage();
  return series.find(s => `${s.market}/${s.symbol}/${s.timeframe}` === demoKey);
}

export async function demoBook(strategyId: string): Promise<Book | null> {
  const row = await db.paperBook.findUnique({
    where: { strategyId_provider_symbol: { strategyId, provider: "Manual", symbol: demoSeries.symbol } },
    include: { events: { orderBy: { version: "desc" }, take: 10, select: { detail: true } } },
  });
  if (!row) return null;
  return { ...row, settings: row.settings as Settings, state: row.state as BookState, events: row.events.map(e => e.detail) as Book["events"] };
}

export async function replayDemoQuote(userId: string, book: Book) {
  const { quote, pending, qty } = book.state;
  // Keep the quote strictly newer than both the queued instruction and the previous quote.
  const at = new Date(Math.max(Date.now(), (pending?.after ?? 0) + 1, (quote ? Date.parse(quote.at) : 0) + 1)).toISOString();
  return applyPaper(userId, book.id, {
    kind: "tick",
    quote: qty > 0 ? { at, bid: 5993.5, ask: 5993.75 } : { at, bid: 6003.25, ask: 6003.5 },
  }, book.version);
}
