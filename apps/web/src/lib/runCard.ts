import "server-only";
import type { AgentReply, AgentStep } from "@/lib/agent/types";
import { codeAnswer } from "@/lib/answer";
import { notTested, isCard, type Card } from "@/lib/card";
import { stepsNote } from "@/lib/agentHistory";
import { applyEdits } from "@/lib/draft";
import { plainError } from "@/lib/plainError";
import { STOPPED } from "@/lib/chatView";
import { NOT_ON_CARD, reviewed, withGaps, type CardReviewer } from "@/lib/agent/review";
import { db } from "@/lib/db";
import { runTool } from "@/lib/research/tools";
import type { Template } from "@/lib/research/setups";

/** The card as the desk saved it. What the page sends is only its id, so the settings cannot be changed on the way. */
async function savedCard(userId: string, chatId: string, id: string): Promise<Card | null> {
  const rows = await db.chatMessage.findMany({ where: { chatId, chat: { userId }, role: "assistant" }, orderBy: { id: "desc" }, take: 30, select: { steps: true } });
  for (const r of rows) for (const s of (r.steps as unknown as AgentStep[] | null) ?? []) if (s.ok && isCard(s.result) && s.result.id === id) return s.result;
  return null;
}

/** Said before the numbers, so a result is not read as a test of what was left out. */
const leftOut = (left: string[]) => (left.length ? `**Your whole idea was not tested.** Left out: ${[...new Set(left)].join("; ")}.\n\n` : "");

/** Runs a card the user pressed Run on. No model is involved. */
export async function runCard(userId: string, chatId: string, id: string, live?: (s: AgentStep) => void): Promise<AgentReply> {
  const card = await savedCard(userId, chatId, id);
  if (!card) return { ok: false, error: "That card is no longer in this chat. Ask for the test again.", steps: [] };
  if (card.problems?.length) return { ok: true, text: `**Nothing ran.** The card is not complete. ${card.problems.map((p) => p.text).join(" ")}`, providers: [], steps: [] };
  let step: AgentStep, started: string | null = null;
  try {
    const out = await runTool({ userId, via: "agent", words: card.words, ...(card.problems ? { confirmed: true } : {}) }, card.tool, card.args);
    step = { tool: card.tool, args: card.args, ok: true, result: out.data, ...(out.runId ? { runId: out.runId } : {}) };
    // A test that runs on GitHub Actions has no result yet: what started is the answer.
    if (card.tool === "test_option_idea") started = `**Started, no result yet.** The option test runs on GitHub Actions${out.runId ? ` (run ${out.runId})` : ""} and takes about 10 to 30 minutes. Ask me for it then. Only the days before the held back ones are read.`;
  } catch (e) {
    // A card is run by the user, not a model: a note that a model was told to fix it means nothing here.
    const said = (e as { say?: string }).say;
    const error = e instanceof Error ? e.message : "it failed";
    const say = said && /agent filled a setting wrongly/.test(said) ? `A setting on the card is not one the test can use: ${plainError(error, "check the card's settings")}. Change it on the card and press Run again.` : said;
    step = { tool: card.tool, args: card.args, ok: false, error, ...(say ? { say } : {}) };
  }
  live?.(step);
  const answer = codeAnswer([step]) ?? started ?? `**Did not run.** ${step.say ?? plainError(step.error ?? "")}`;
  const text = step.ok ? leftOut(card.notTested) + answer : answer;
  return { ok: true, text, providers: [], steps: [step] };
}

/** Runs every open card, for a user who typed "run it" instead of pressing the button. Null when there is none to run. */
export async function runOpenCards(userId: string, chatId: string, live?: (s: AgentStep) => void, stopped: () => Promise<boolean> = async () => false): Promise<AgentReply | null> {
  const cards = await openCards(userId, chatId, true);
  if (!cards.length) return null;
  const blank = cards.flatMap((c) => c.problems!.map((p) => (cards.length > 1 ? `${String(c.args.symbol)}: ${p.text}` : p.text)));
  if (blank.length) return { ok: true, text: `**Nothing ran.** The card above is not complete. ${blank.join(" ")}`, providers: [], steps: [] };
  // Typing "run it" is not agreeing to a smaller idea than the one asked for. Only the button on the card says that.
  // What the card review found counts too: it is on the card, and typing is not agreeing to drop it.
  const asked = [...new Set(cards.flatMap((c) => [...(c.args.template ? notTested(`${c.words}\n${c.pasted ?? ""}`, c.args.template as Template, (c.args.params ?? {}) as Record<string, unknown>) : []), ...reviewed(c).map((x) => x.slice(NOT_ON_CARD.length).trim())]))];
  if (asked.length) return { ok: true, text: `**Nothing ran.** This test cannot hold part of your idea: ${asked.join("; ")}. Running without it would test a different idea. Press "Run without these" on the card if you want that, or change the rule.`, providers: [], steps: [] };
  const steps: AgentStep[] = [], failed: string[] = [], started: string[] = [];
  for (const c of cards) {
    if (await stopped()) return { ok: false, error: STOPPED, steps };
    const r = await runCard(userId, chatId, c.id, live);
    steps.push(...r.steps);
    if (r.ok && !r.steps.some((s) => s.ok)) failed.push(`${String(c.args.symbol)}: ${r.text}`);
    // A test on GitHub Actions has no result to show yet: what started is its answer.
    else if (r.ok && c.tool === "test_option_idea") started.push(r.text);
  }
  const results = codeAnswer(steps);
  return { ok: true, text: [results ? leftOut(cards.flatMap((c) => c.notTested)) + results : "", ...started, ...failed].filter(Boolean).join("\n\n"), providers: [], steps };
}

/**
 * The cards of the newest answer that drafted any, unless a test has run since: a later message may be about them.
 * `lastOnly` takes them from the last answer alone, so a "yes" to a later question never starts an older test.
 */
export async function openCards(userId: string, chatId: string, lastOnly = false): Promise<Card[]> {
  const rows = await db.chatMessage.findMany({ where: { chatId, chat: { userId }, role: "assistant" }, orderBy: { id: "desc" }, take: lastOnly ? 1 : 10, select: { steps: true, tested: true } });
  for (const r of rows) {
    if (r.tested) return [];
    const cards = ((r.steps as unknown as AgentStep[] | null) ?? []).flatMap((s) => (s.ok && isCard(s.result) && s.result.problems ? [s.result] : []));
    if (cards.length) return cards;
  }
  return [];
}

/**
 * The cards of the test that ran last, for a message about it ("remove the range setting"): the words since that test
 * no longer name the rule, and the card still holds it.
 */
export async function ranCards(userId: string, chatId: string): Promise<Card[]> {
  const rows = await db.chatMessage.findMany({ where: { chatId, chat: { userId }, role: "assistant" }, orderBy: { id: "desc" }, take: 10, select: { steps: true, tested: true } });
  const at = rows.findIndex((r) => r.tested);
  if (at < 0) return [];
  for (const r of rows.slice(at)) {
    const cards = ((r.steps as unknown as AgentStep[] | null) ?? []).flatMap((s) => (s.ok && isCard(s.result) && s.result.tool === "test_idea" ? [s.result] : []));
    if (cards.length) return cards;
  }
  return [];
}

/**
 * Changes a saved card by hand. The desk checks it again and saves it in place. Nothing runs. A card the review found
 * gaps in is reviewed again with `review`, since the change may have closed one; the old finds stay when it cannot run.
 */
export async function editCard(userId: string, chatId: string, id: string, edits: Record<string, string>, review?: CardReviewer): Promise<{ ok: true; card: Card } | { ok: false; status: number; error: string }> {
  const chat = await db.chatSession.findFirst({ where: { id: chatId, userId }, select: { busyUntil: true } });
  if (!chat) return { ok: false, status: 404, error: "That chat was not found." };
  if (chat.busyUntil && chat.busyUntil.getTime() > Date.now()) return { ok: false, status: 409, error: "This chat is still working. Change the card when it is done." };
  const rows = await db.chatMessage.findMany({ where: { chatId, chat: { userId }, role: "assistant" }, orderBy: { id: "desc" }, take: 30, select: { id: true, steps: true } });
  for (const r of rows) {
    const steps = (r.steps as unknown as AgentStep[] | null) ?? [];
    const at = steps.findIndex((s) => s.ok && isCard(s.result) && s.result.id === id);
    if (at < 0) continue;
    const old = steps[at].result as Card;
    if (!old.fields) return { ok: false, status: 400, error: "This card cannot be changed by hand. Tell the agent what to change." };
    try {
      const { args, edited } = applyEdits(old, edits);
      const out = await runTool({ userId, via: "agent", draft: true, words: old.words, pasted: old.pasted, cardId: id, edited }, old.tool, args);
      const fresh = out.data as Card;
      const before = reviewed(old);
      const again = before.length && review ? await review(fresh).catch(() => null) : null;
      // Without a new review, what the old one found stays: a change by hand does not make it any less missing.
      const card = again ? withGaps(fresh, again) : { ...fresh, notTested: [...fresh.notTested, ...before.filter((x) => !fresh.notTested.includes(x))] };
      const next = steps.map((s, i) => (i === at ? { ...s, args: card.args, result: card } : s));
      await db.chatMessage.update({ where: { id: r.id }, data: { steps: JSON.parse(JSON.stringify(next)) as object, note: stepsNote(next) } });
      return { ok: true, card };
    } catch (e) {
      return { ok: false, status: 400, error: (e as { say?: string }).say ?? plainError(e instanceof Error ? e.message : "", "That change could not be made.") };
    }
  }
  return { ok: false, status: 404, error: "That card is no longer in this chat. Ask for the test again." };
}
