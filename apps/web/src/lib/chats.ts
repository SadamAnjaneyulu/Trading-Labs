import "server-only";
import { db } from "@/lib/db";
import type { AgentReply, AgentStep, ChatMessage, Provider } from "@/lib/ai";
import { freshHistory, stepsNote, testedNew } from "@/lib/agentHistory";
import { chatAccess, type ChatAccess } from "@/lib/runAccess";
import { fitSteps, pickPage, UNFINISHED, type ChatListItem, type OpenChat } from "@/lib/chatView";

/** A little over the 300 s limit of the function that works out an answer. */
const BUSY_MS = 310_000;
const PAGE = 20;

export type Started = { ok: true; history: ChatMessage[]; access: ChatAccess } | { ok: false; status: number; error: string };

/** Saves the question, marks the chat as working and returns what the model may see of it, earlier results included. */
export async function startAnswer(userId: string, id: string, question: string): Promise<Started> {
  const title = question.trim().split("\n")[0].slice(0, 90);
  await db.chatSession.createMany({ data: [{ id, userId, title }], skipDuplicates: true });
  const now = new Date();
  const got = await db.chatSession.updateMany({
    where: { id, userId, OR: [{ busyUntil: null }, { busyUntil: { lt: now } }] },
    data: { busyUntil: new Date(now.getTime() + BUSY_MS), updatedAt: now },
  });
  if (!got.count) {
    const mine = await db.chatSession.findFirst({ where: { id, userId }, select: { id: true } });
    return mine ? { ok: false, status: 409, error: "This chat is still working on its last question. Start a new chat to test another idea now." } : { ok: false, status: 404, error: "That chat was not found." };
  }
  await db.chatMessage.create({ data: { chatId: id, role: "user", content: question } });
  const rows = await db.chatMessage.findMany({ where: { chatId: id }, orderBy: { id: "desc" }, take: 40, select: { role: true, content: true, note: true, tested: true } });
  const seen = freshHistory(rows.reverse());
  return { ok: true, access: chatAccess(seen), history: seen.map((r) => ({ role: r.role as "user" | "assistant", content: r.content + r.note })) };
}

/** Saves the answer with everything its page shows, and frees the chat. False when it could not be saved. */
export async function saveAnswer(id: string, reply: AgentReply): Promise<boolean> {
  const { steps } = reply;
  const done = steps.some((s) => s.ok);
  const content = reply.ok ? reply.text : done ? UNFINISHED : "";
  const free = db.chatSession.update({ where: { id }, data: { busyUntil: null, updatedAt: new Date() } });
  try {
    await db.$transaction([
      db.chatMessage.create({
        data: {
          chatId: id, role: "assistant", content, provider: reply.ok ? (reply.providers.at(-1) ?? null) : null, error: reply.ok ? null : reply.error,
          steps: JSON.parse(JSON.stringify(fitSteps(steps))) as object, note: stepsNote(steps), tested: testedNew(steps),
        },
      }),
      free,
    ]);
    return true;
  } catch (e) {
    console.error("chat answer could not be saved", e);
    await db.chatSession.updateMany({ where: { id }, data: { busyUntil: null } }).catch(() => null);
    return false;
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
