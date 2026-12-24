import "server-only";
import type { AgentReply, AgentStep } from "@/lib/ai";
import { codeAnswer } from "@/lib/answer";
import { isCard, type Card } from "@/lib/card";
import { db } from "@/lib/db";
import { runTool } from "@/lib/research/tools";

/** The card as the desk saved it. What the page sends is only its id, so the settings cannot be changed on the way. */
async function savedCard(userId: string, chatId: string, id: string): Promise<Card | null> {
  const rows = await db.chatMessage.findMany({ where: { chatId, chat: { userId }, role: "assistant" }, orderBy: { id: "desc" }, take: 30, select: { steps: true } });
  for (const r of rows) for (const s of (r.steps as unknown as AgentStep[] | null) ?? []) if (s.ok && isCard(s.result) && s.result.id === id) return s.result;
  return null;
}

/** Runs a card the user pressed Run on. No model is involved. */
export async function runCard(userId: string, chatId: string, id: string, live?: (s: AgentStep) => void): Promise<AgentReply> {
  const card = await savedCard(userId, chatId, id);
  if (!card) return { ok: false, error: "That card is no longer in this chat. Ask for the test again.", steps: [] };
  let step: AgentStep;
  try {
    const out = await runTool({ userId, via: "agent", words: card.words }, card.tool, card.args);
    step = { tool: card.tool, args: card.args, ok: true, result: out.data, ...(out.runId ? { runId: out.runId } : {}) };
  } catch (e) {
    const say = (e as { say?: string }).say;
    const error = e instanceof Error ? e.message : "it failed";
    step = { tool: card.tool, args: card.args, ok: false, error, ...(say ? { say } : {}) };
  }
  live?.(step);
  const text = codeAnswer([step]) ?? `**Did not run.** ${step.say ?? step.error ?? ""}`;
  return { ok: true, text, providers: [], steps: [step] };
}
