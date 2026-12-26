import "server-only";
import { db } from "@/lib/db";
import type { AgentReply, AgentStep, ChatMessage, Provider } from "@/lib/agent/types";
import { freshHistory, modelView, stepsNote, testedNew } from "@/lib/agentHistory";
import { chatAccess, type ChatAccess } from "@/lib/runAccess";
import { fitSteps, pickPage, STOPPED, UNFINISHED, type ChatListItem, type OpenChat } from "@/lib/chatView";

/** A little over the 300 s limit of the function that works out an answer. */
const BUSY_MS = 310_000;
const PAGE = 20;

/** One question being answered. `until` marks who holds the chat: Stop takes it away, and so does a later question. */
export type Turn = { until: Date; questionId: number };
export type Started = { ok: true; history: ChatMessage[]; access: ChatAccess; turn: Turn } | { ok: false; status: number; error: string };

const titleOf = (question: string) => question.trim().split("\n")[0].slice(0, 90);

/**
 * Saves the question, marks the chat as working and returns what the model may see of it, earlier results included.
 * `replace` is an earlier question the user edited: it and everything after it leave the chat. Its test runs stay in
 * the research ledger and still count as tries.
 */
export async function startAnswer(userId: string, id: string, question: string, replace?: number): Promise<Started> {
  const title = titleOf(question);
  await db.chatSession.createMany({ data: [{ id, userId, title }], skipDuplicates: true });
  const now = new Date(), until = new Date(now.getTime() + BUSY_MS);
  const got = await db.chatSession.updateMany({
    where: { id, userId, OR: [{ busyUntil: null }, { busyUntil: { lt: now } }] },
    data: { busyUntil: until, updatedAt: now },
  });
  if (!got.count) {
    const mine = await db.chatSession.findFirst({ where: { id, userId }, select: { id: true } });
    return mine ? { ok: false, status: 409, error: "This chat is still working on its last question. Start a new chat to test another idea now." } : { ok: false, status: 404, error: "That chat was not found." };
  }
  if (replace !== undefined) {
    const old = await db.chatMessage.findFirst({ where: { id: replace, chatId: id, role: "user" }, select: { id: true } });
    if (!old) {
      await db.chatSession.updateMany({ where: { id, busyUntil: until }, data: { busyUntil: null } });
      return { ok: false, status: 409, error: "That message is no longer in this chat. Open the chat again." };
    }
    await db.chatMessage.deleteMany({ where: { chatId: id, id: { gte: replace } } });
    if (!(await db.chatMessage.findFirst({ where: { chatId: id }, select: { id: true } }))) await db.chatSession.updateMany({ where: { id }, data: { title } });
  }
  const asked = await db.chatMessage.create({ data: { chatId: id, role: "user", content: question }, select: { id: true } });
  const rows = await db.chatMessage.findMany({ where: { chatId: id }, orderBy: { id: "desc" }, take: 40, select: { role: true, content: true, note: true, tested: true } });
  const seen = freshHistory(rows.reverse());
  return { ok: true, turn: { until, questionId: asked.id }, access: chatAccess(seen), history: seen.map((r) => ({ role: r.role as "user" | "assistant", content: modelView(r) })) };
}

/** True once this turn no longer holds its chat. A database that cannot be read does not stop an answer. */
export async function wasStopped(id: string, turn: Turn): Promise<boolean> {
  return db.chatSession.findFirst({ where: { id, busyUntil: turn.until }, select: { id: true } }).then((r) => r === null, () => false);
}

/** The Stop button: frees the chat and says so in it. False when nothing was being answered. */
export async function stopAnswer(userId: string, id: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const got = await tx.chatSession.updateMany({ where: { id, userId, busyUntil: { gt: new Date() } }, data: { busyUntil: null, updatedAt: new Date() } });
    if (!got.count) return false;
    await tx.chatMessage.create({ data: { chatId: id, role: "assistant", content: STOPPED } });
    return true;
  });
}

/**
 * Takes a chat and its messages out. The tests it ran are kept apart in the research ledger, so they stay under Runs
 * and still count as tries. An answer still being worked out finds its chat gone and stops.
 */
export async function deleteChat(userId: string, id: string): Promise<boolean> {
  return (await db.chatSession.deleteMany({ where: { id, userId } })).count > 0;
}

/**
 * Saves the answer with everything its page shows, and frees the chat. After a Stop the answer is dropped, but what
 * had already run is kept under the "stopped" line, so no test goes unseen.
 */
export async function saveAnswer(id: string, turn: Turn, reply: AgentReply): Promise<"saved" | "stopped" | "failed"> {
  const { steps } = reply;
  const done = steps.some((s) => s.ok);
  const content = reply.ok ? reply.text : done ? UNFINISHED : "";
  const ran = () => ({ steps: JSON.parse(JSON.stringify(fitSteps(steps))) as object, note: stepsNote(steps), tested: testedNew(steps) });
  try {
    return await db.$transaction(async (tx) => {
      const mine = await tx.chatSession.updateMany({ where: { id, busyUntil: turn.until }, data: { busyUntil: null, updatedAt: new Date() } });
      if (mine.count) {
        await tx.chatMessage.create({ data: { chatId: id, role: "assistant", content, provider: reply.ok ? (reply.providers.at(-1) ?? null) : null, error: reply.ok ? null : reply.error, ...ran() } });
        return "saved";
      }
      const next = await tx.chatMessage.findFirst({ where: { chatId: id, id: { gt: turn.questionId } }, orderBy: { id: "asc" }, select: { id: true, role: true, content: true } });
      if (steps.length && next?.role === "assistant" && next.content === STOPPED) await tx.chatMessage.update({ where: { id: next.id }, data: ran() });
      return "stopped";
    });
  } catch (e) {
    console.error("chat answer could not be saved", e);
    await db.chatSession.updateMany({ where: { id, busyUntil: turn.until }, data: { busyUntil: null } }).catch(() => null);
    return "failed";
  }
}

const busy = (until: Date | null) => until !== null && until.getTime() > Date.now();

export async function listChats(userId: string, q: string, take: number): Promise<{ chats: ChatListItem[]; more: boolean }> {
  const rows = await db.chatSession.findMany({
    where: { userId, ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { messages: { some: { role: "user", content: { contains: q, mode: "insensitive" } } } }] } : {}) },
    orderBy: { updatedAt: "desc" }, take: take + 1, select: { id: true, title: true, updatedAt: true, busyUntil: true },
  });
  return { chats: rows.slice(0, take).map((r) => ({ id: r.id, title: r.title, updatedAt: r.updatedAt.toISOString(), busy: busy(r.busyUntil) })), more: rows.length > take };
}

/** The newest messages of one chat, or the ones before `before`. */
export async function openChat(userId: string, id: string, before?: number): Promise<OpenChat | null> {
  const chat = await db.chatSession.findFirst({ where: { id, userId }, select: { id: true, title: true, busyUntil: true } });
  if (!chat) return null;
  const rows = await db.chatMessage.findMany({
    where: { chatId: id, ...(before ? { id: { lt: before } } : {}) }, orderBy: { id: "desc" }, take: PAGE + 1,
    select: { id: true, role: true, content: true, provider: true, steps: true, error: true },
  });
  const { page, more } = pickPage(rows, PAGE);
  return {
    id: chat.id, title: chat.title, busy: busy(chat.busyUntil), more,
    messages: page.map((r) => ({ id: r.id, role: r.role as "user" | "assistant", content: r.content, provider: (r.provider as Provider | null) ?? undefined, steps: (r.steps as unknown as AgentStep[] | null) ?? undefined, error: r.error ?? undefined })),
  };
}
