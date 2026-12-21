import "server-only";
import { db } from "./db";
import { PaperError, transition, type Book, type BookState, type Command, type Settings } from "./paper";

export async function books(userId: string): Promise<Book[]> {
  const rows = await db.paperBook.findMany({
    where: { strategy: { userId } }, orderBy: { createdAt: "desc" },
    include: { events: { orderBy: { version: "desc" }, take: 30, select: { detail: true } } },
  });
  return rows.map(({ createdAt: _, events, ...b }) => ({ ...b, events: events.map(e => e.detail) })) as Book[];
}

export async function applyPaper(userId: string, id: string, cmd: Command, expected?: number,
  mapping?: { provider: string; symbol: string }) {
  const b = await db.paperBook.findFirst({ where: { id, strategy: { userId } } });
  if (!b) throw new PaperError("Paper book unavailable.");
  if (expected !== undefined && b.version !== expected) throw new PaperError("Book changed. Refresh before retrying.");
  if (mapping ? mapping.provider !== b.provider || mapping.symbol !== b.symbol : cmd.kind === "tick" && b.provider !== "Manual")
    throw new PaperError("Quote does not match the configured source and instrument.");
  const { state, event } = transition(b.state as BookState, b.settings as Settings, cmd);
  const version = b.version + 1;
  await db.$transaction(async tx => {
    const result = await tx.paperBook.updateMany({ where: { id, version: b.version }, data: { version, state } });
    if (result.count !== 1) throw new PaperError("Concurrent update. Refresh before retrying.");
    if (event) await tx.paperEvent.create({ data: { bookId: id, version, detail: event } });
  });
  return { state, event, version };
}
