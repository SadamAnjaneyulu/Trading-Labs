"use server";
import { z } from "zod";
import { requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { applyPaper, books } from "@/lib/paperStore";
import { command, initial, PaperError, provider, settings, symbol, type Book, type Command } from "@/lib/paper";
import { currencyFor } from "@/lib/propDesk";
import type { Result } from "./actions";

const create = z.object({ strategyId: z.string().cuid(), provider, symbol, settings }).strict();
export async function paperAction(input: { create: z.input<typeof create> } | { id: string; version: number; command: Command } | null): Promise<Result<Book[]>> {
  try {
    const userId = await requireUserId();
    if (input && "create" in input) {
      const d = create.parse(input.create);
      const s = await db.strategy.findFirst({ where: { userId, id: d.strategyId }, select: { market: true } });
      if (!s || currencyFor(s.market) !== d.settings.currency) throw new PaperError("Choose a strategy with matching currency.");
      if (d.provider !== "Manual" && (d.provider === "ProjectX" ? s.market !== "US futures prop" : !s.market.startsWith("Indian ")))
        throw new PaperError("Select an Indian strategy for Indian feeds or a US futures prop strategy for ProjectX.");
      if (await db.paperBook.count({ where: { strategy: { userId } } }) >= 30) throw new PaperError("Maximum 30 paper books.");
      await db.paperBook.create({ data: { ...d, state: initial } });
    } else if (input) {
      const d = z.object({ id: z.string().cuid(), version: z.number().int().nonnegative(), command }).parse(input);
      await applyPaper(userId, d.id, d.command, d.version);
    }
    return { ok: true, data: await books(userId) };
  } catch (e) {
    const error = e instanceof PaperError ? e.message : e instanceof z.ZodError ? e.issues.map(i => i.path.join(" ") + " " + i.message).join(". ")
      : "Could not update paper trading. Check sign-in and duplicate books, then refresh.";
    return { ok: false, error };
  }
}

export async function exportPaper(id: string): Promise<Result<string>> {
  const userId = await requireUserId();
  const events = await db.paperEvent.findMany({ where: { bookId: z.string().cuid().parse(id), book: { strategy: { userId } } },
    orderBy: { version: "asc" }, select: { detail: true }, take: 50001 });
  if (events.length > 50000) return { ok: false, error: "Too many events for a single export." };
  const lines = events.flatMap(e => {
    const item = e.detail as { pnl?: number; day?: string };
    return item.pnl == null ? [] : [`${item.day},${item.pnl}`];
  });
  return lines.length ? { ok: true, data: ["date,pnl", ...lines].join("\n") } : { ok: false, error: "No closed trades yet." };
}
