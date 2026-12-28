import "server-only";
import { after } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { agentEnv } from "@/lib/agentEnv";
import { dbMeter } from "@/lib/meterDb";
import { keepStandingRule, lessonsFor } from "@/lib/lessonsDb";
import { runCard, runOpenCards } from "@/lib/runCard";
import { cardReviewer, readImage, readPaper, runAgent, type AgentLive, type AgentReply } from "@/lib/agent";
import { makeToolRunner } from "@/lib/agentTools";
import { askEngineAgent, engineAgentOn } from "@/lib/agent/engineAgent";
import { heldSeries } from "@/lib/research/held";
import { recordChatRead } from "@/lib/research/chatSeen";
import { db } from "@/lib/db";
import { isAdminEmail } from "@/lib/admin";
import { saveAnswer, startAnswer, wasStopped } from "@/lib/chats";
import { saysRun } from "@/lib/research/setups";
import { STOPPED } from "@/lib/chatView";
import { MAX_IMAGE_CHARS, MAX_PAPER_CHARS } from "@/lib/researchPaper";

// Model and research tool calls share the function runtime.
/** Said when a message set a standing rule. */
const standingSaid = (rule: string) => `Saved as a standing rule, sent with every request from now on: "${rule}". Switch it off or delete it in Settings, under Agent lessons.`;

export const maxDuration = 300;

const Body = z.object({ chatId: z.uuid(), question: z.string().trim().min(1).max(60_000), page: z.string().max(60).optional(),
  /** An earlier question the user edited. It and what followed are replaced. */
  replace: z.number().int().positive().optional(),
  /** The text of an attached paper, read in the browser. It is used once and not stored. */
  paper: z.object({ name: z.string().trim().min(1).max(200), text: z.string().max(MAX_PAPER_CHARS), note: z.string().max(2_000),
    /** An attached picture instead of text: a small JPEG, PNG or WebP made in the browser. Used once and not stored. */
    image: z.string().max(MAX_IMAGE_CHARS).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/).optional() }).optional(),
  /** The id of a test card the user pressed Run on. */
  card: z.uuid().optional(),
  /** The page reads the answer while it is written, one JSON object per line. */
  stream: z.boolean().optional() });

/** One question in one saved chat. The answer is saved here, so it is kept when the page that asked has gone. */
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return Response.json({ ok: false, error: "Sign in first." }, { status: 401 });
  // Only the desk's admins can use the agent, so nobody else can use up the free daily quota.
  if (!isAdminEmail(session.user?.email)) return Response.json({ ok: false, error: "The assistant is only open to the desk's admins." }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "That message could not be read." }, { status: 400 });
  const { chatId, page, replace, paper } = parsed.data;
  const started = await startAnswer(userId, chatId, parsed.data.question.replaceAll("\0", ""), replace);
  if (!started.ok) return Response.json({ ok: false, error: started.error }, { status: started.status });
  const { turn } = started;

  const answer = async (live?: AgentLive) => {
    // "From now on ..." is kept first, so this answer already follows it.
    const kept = paper || parsed.data.card ? null : await keepStandingRule(userId, parsed.data.question);
    const lessons = paper ? [] : await lessonsFor(userId, parsed.data.question);
    const work = parsed.data.card
      ? runCard(userId, chatId, parsed.data.card, live?.step)
      : paper?.image
      ? readImage({ name: paper.name, image: paper.image }, paper.note, agentEnv(), fetch, undefined, dbMeter()).then((r) => { r.steps.forEach((s) => live?.step(s)); return r; })
      : paper
      ? readPaper(paper, paper.note, agentEnv(), fetch, undefined, dbMeter()).then((r) => { r.steps.forEach((s) => live?.step(s)); return r; })
      : (saysRun(parsed.data.question, true) ? runOpenCards(userId, chatId, live?.step, () => wasStopped(chatId, turn)) : Promise.resolve(null)).then((ran) => ran ?? (engineAgentOn()
        ? db.oosLock.findMany({ where: { userId }, select: { series: true, oosStart: true } })
          .then((locks) => askEngineAgent(started.history, process.env, lessons, live, heldSeries(locks),
            (read) => recordChatRead(userId, chatId, parsed.data.question, read)))
        : runAgent(started.history, agentEnv(), makeToolRunner(userId, started.access, chatId, cardReviewer(agentEnv(), fetch, dbMeter())), fetch, page, undefined, () => wasStopped(chatId, turn), live, dbMeter(), lessons)));
    const done = await work.catch((e): AgentReply => {
      console.error("agent failed", e);
      return { ok: false, error: "Something went wrong on the server. Try again.", steps: [] };
    });
    const reply: AgentReply = kept && done.ok ? { ...done, text: `${standingSaid(kept)}\n\n${done.text}` } : done;
    const saved = await saveAnswer(chatId, turn, reply);
    const questionId = turn.questionId;
    if (saved === "stopped") return { status: 200, body: { ok: false, error: STOPPED, steps: reply.steps, saved: true, questionId } };
    return { status: reply.ok ? 200 : 503, body: { ...reply, saved: saved === "saved", questionId } };
  };

  if (!parsed.data.stream) {
    const { body, status } = await answer();
    return Response.json(body, { status });
  }

  const encoder = new TextEncoder();
  let out: ReadableStreamDefaultController<Uint8Array> | undefined;
  const lines = new ReadableStream<Uint8Array>({ start(c) { out = c; }, cancel() { out = undefined; } });
  // Writing never fails the work: a page that has gone just stops being written to.
  const send = (event: object) => {
    try { out?.enqueue(encoder.encode(JSON.stringify(event) + "\n")); } catch { out = undefined; }
  };
  const work = answer({ text: (delta) => send({ type: "text", delta }), reset: () => send({ type: "reset" }), step: (step) => send({ type: "step", step }) })
    .then(({ body, status }) => {
      // The steps have already gone one by one.
      const { steps: _sent, ...reply } = body;
      send({ type: "done", status, reply });
    })
    .catch((e) => console.error("answer stream failed", e))
    .finally(() => {
      try { out?.close(); } catch { /* already closed */ }
    });
  // The function stays up until the answer is saved, also when nobody is reading.
  after(work);
  // no-transform: compression would hold the lines back.
  return new Response(lines, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform" } });
}
