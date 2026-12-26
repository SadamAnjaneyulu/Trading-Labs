import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/admin";
import { editCard } from "@/lib/runCard";
import { cardReviewer } from "@/lib/agent/review";
import { agentEnv } from "@/lib/agentEnv";
import { dbMeter } from "@/lib/meterDb";

const Body = z.object({ chatId: z.uuid(), card: z.uuid(), edits: z.record(z.string().max(60), z.string().max(120)).refine((e) => Object.keys(e).length > 0 && Object.keys(e).length <= 30) });

/** Changes settings on a test card. Nothing is run. */
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return Response.json({ ok: false, error: "Sign in first." }, { status: 401 });
  if (!isAdminEmail(session.user?.email)) return Response.json({ ok: false, error: "The assistant is only open to the desk's admins." }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "That change could not be read." }, { status: 400 });
  const r = await editCard(userId, parsed.data.chatId, parsed.data.card, parsed.data.edits, cardReviewer(agentEnv(), fetch, dbMeter()));
  return Response.json(r, { status: r.ok ? 200 : r.status });
}
