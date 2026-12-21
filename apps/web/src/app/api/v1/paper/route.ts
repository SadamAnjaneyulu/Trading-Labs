import { z } from "zod";
import { authenticate } from "@/lib/apiKeys";
import { command, PaperError, provider, symbol } from "@/lib/paper";
import { applyPaper } from "@/lib/paperStore";
import { db } from "@/lib/db";

const input = z.object({ bookId: z.string().cuid(), provider, symbol, command, version: z.number().int().nonnegative().optional() }).strict();
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return reply({ error: a.error }, a.status);
  return reply(await db.paperBook.findMany({ where: { strategy: { userId: a.userId } } }));
}

export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return reply({ error: a.error }, a.status);
  if (Number(req.headers.get("content-length") || Infinity) > 4096) return reply({ error: "Send a single quote or signal." }, 413);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Invalid paper request." }, 400);
  const p = parsed.data;
  if (p.command.kind !== "tick" && p.version == null) return reply({ error: "Signals need the current book version." }, 400);
  try {
    return reply(await applyPaper(a.userId, p.bookId, p.command, p.version, { provider: p.provider, symbol: p.symbol }));
  } catch (e) {
    return e instanceof PaperError ? reply({ error: e.message }, 409) : reply({ error: "Paper service unavailable." }, 503);
  }
}
