import { z } from "zod";
import { authenticate } from "@/lib/apiKeys";
import { command, PaperError, provider, symbol } from "@/lib/paper";
import { applyPaper } from "@/lib/paperStore";
import { db } from "@/lib/db";
import { apiError } from "@/lib/apiReply";

const input = z.object({ bookId: z.string().cuid(), provider, symbol, command, version: z.number().int().nonnegative().optional() }).strict();
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status, a.error);
  return reply(await db.paperBook.findMany({ where: { strategy: { userId: a.userId } } }));
}

export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status, a.error);
  if (Number(req.headers.get("content-length") || Infinity) > 4096) return apiError(413, "Send a single quote or signal.");
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid paper request.");
  const p = parsed.data;
  if (p.command.kind !== "tick" && p.version == null) return apiError(400, "Signals need the current book version.");
  try {
    return reply(await applyPaper(a.userId, p.bookId, p.command, p.version, { provider: p.provider, symbol: p.symbol }));
  } catch (e) {
    return e instanceof PaperError ? apiError(409, e.message) : apiError(503, "Paper service unavailable.");
  }
}
