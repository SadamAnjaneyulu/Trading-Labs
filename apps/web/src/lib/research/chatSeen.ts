/**
 * What the chat agent read goes in the research ledger: the days count as seen, and each row of a tested table counts
 * as a try, as for any other run.
 */
import { db } from "@/lib/db";

export type ChatRead = { market: string; symbol: string; from: string; to: string; tries: number };

export const chatReadRuns = (userId: string, chatId: string, question: string, read: ChatRead[]) =>
  read.map((r) => ({
    userId,
    label: `Agent chat: ${question.replace(/\s+/g, " ").trim().slice(0, 90)}`,
    grid: {},
    combinations: r.tries,
    dataset: { market: r.market, symbol: r.symbol, from: r.from, to: r.to },
    summary: { kind: "chat_read", via: "agent", chatId },
  }));

export async function recordChatRead(userId: string, chatId: string, question: string, read: ChatRead[]): Promise<void> {
  await db.searchRun.createMany({ data: chatReadRuns(userId, chatId, question, read) });
}
