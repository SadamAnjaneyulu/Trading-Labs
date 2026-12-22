import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { agentEnv } from "@/lib/agentEnv";
import { runAgent, type AgentReply } from "@/lib/ai";
import { makeToolRunner } from "@/lib/agentTools";
import { isAdminEmail } from "@/lib/admin";
import { saveAnswer, startAnswer, wasStopped } from "@/lib/chats";
import { STOPPED } from "@/lib/chatView";

// Model and research tool calls share the function runtime.
export const maxDuration = 300;

const Body = z.object({ chatId: z.uuid(), question: z.string().trim().min(1).max(60_000), page: z.string().max(60).optional(),
  /** An earlier question the user edited. It and what followed are replaced. */
  replace: z.number().int().positive().optional() });

/** One question in one saved chat. The answer is saved here, so it is kept when the page that asked has gone. */
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return Response.json({ ok: false, error: "Sign in first." }, { status: 401 });
  // Only the desk's admins can use the agent, so nobody else can use up the free daily quota.
  if (!isAdminEmail(session.user?.email)) return Response.json({ ok: false, error: "The assistant is only open to the desk's admins." }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "That message could not be read." }, { status: 400 });
  const { chatId, page, replace } = parsed.data;
  const started = await startAnswer(userId, chatId, parsed.data.question.replaceAll("\0", ""), replace);
  if (!started.ok) return Response.json({ ok: false, error: started.error }, { status: started.status });
  const { turn } = started;
  const reply = await runAgent(started.history, agentEnv(), makeToolRunner(userId, started.access), fetch, page, undefined, () => wasStopped(chatId, turn)).catch((e): AgentReply => {
    console.error("agent failed", e);
    return { ok: false, error: "Something went wrong on the server. Try again.", steps: [] };
  });
  const saved = await saveAnswer(chatId, turn, reply);
  const questionId = turn.questionId;
  if (saved === "stopped") return Response.json({ ok: false, error: STOPPED, steps: reply.steps, saved: true, questionId });
  return Response.json({ ...reply, saved: saved === "saved", questionId }, { status: reply.ok ? 200 : 503 });
}
