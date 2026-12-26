/**
 * What the agent remembers of a chat. The newest messages go whole; the user's own earlier requests that no longer
 * fit go as one short note, so a long chat keeps its thread instead of being cut. Results never go in: a model that
 * remembers what made money would be fitting the past. Pure.
 */
import { ownWords } from "../pasted";
import { ruleSoFar } from "../research/setups";
import { AI_SETTINGS } from "./settings";
import type { ChatMessage } from "./types";

/** Keep the newest messages that fit the input budget. The newest user message is always kept, cut if needed. */
export function trimHistory(messages: ChatMessage[], maxChars = AI_SETTINGS.maxInputChars, maxMessages = AI_SETTINGS.maxMessages): ChatMessage[] {
  // Long code in earlier turns is left out, so it cannot push the request itself out of the chat.
  const recent = messages.filter((m) => m.content.trim()).slice(-maxMessages)
    .map((m, i, all) => (i === all.length - 1 ? m : { ...m, content: m.content.replace(/```[\s\S]{300,}?```/g, "[code left out]") }));
  const out: ChatMessage[] = [];
  let used = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    if (used + m.content.length > maxChars) {
      if (out.length === 0) out.unshift({ ...m, content: m.content.slice(-maxChars) });
      break;
    }
    out.unshift(m);
    used += m.content.length;
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}
/** Longest note of earlier requests, so it never crowds out the conversation itself. */
export const EARLIER_CHARS = 600;

/** The user's own earlier requests that the trimmed chat left out, newest last, each cut short. Empty when none were. */
export function earlierNote(history: ChatMessage[], kept: ChatMessage[]): string {
  const asked = history.filter((m) => m.role === "user" && m.content.trim());
  const dropped = asked.slice(0, Math.max(0, asked.length - kept.filter((m) => m.role === "user").length));
  if (!dropped.length) return "";
  const lines: string[] = [];
  let used = 0;
  for (const m of dropped.slice().reverse()) {
    const one = m.content.replace(/```[\s\S]*?```/g, "[code]").replace(/\s+/g, " ").trim();
    const line = `"${one.length > 160 ? `${one.slice(0, 160)}...` : one}"`;
    if (used + line.length > EARLIER_CHARS) break;
    lines.unshift(line);
    used += line.length;
  }
  return lines.length ? `Earlier in this chat the user asked: ${lines.join(" ")}` : "";
}

/** Longest note of what the chat has settled. */
export const FACTS_CHARS = 900;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

/**
 * What the whole chat has settled, read by code from every message and not only the ones that fit: the user's rule so
 * far, the newest card waiting, the runs started and the newest refusal. It rides with every request, so a setting
 * agreed long ago is not lost when old messages are cut. Never a result: only settings, run ids and refusals. Pure.
 */
export function settledFacts(history: ChatMessage[]): string {
  const parts: string[] = [];
  const said = ruleSoFar(ownWords(history));
  if (said) parts.push(said);
  const lines = history.filter((m) => m.role === "assistant").flatMap((m) =>
    (/\[App note, not shown to the user\. Tools used for this answer:\n([\s\S]*?)\]\s*$/.exec(m.content)?.[1] ?? "").split("\n").filter(Boolean));
  const card = lines.findLastIndex((l) => l.includes("card drafted, not run"));
  const ran = lines.findLastIndex((l) => l.includes("(run id"));
  if (card > ran) parts.push(`The newest card is waiting, not run: ${clip(lines[card].replace(" card drafted, not run", ""), 300)}.`);
  const runs = lines.filter((l) => l.includes("(run id")).slice(-3).map((l) => `${l.split(" ")[0]}${/\(run id [^)]+\)/.exec(l)?.[0] ?? ""}`);
  if (runs.length) parts.push(`Runs started in this chat, newest last: ${runs.join(", ")}.`);
  const refused = lines.findLast((l) => l.includes(" failed: "));
  if (refused) parts.push(`The newest refusal: ${clip(refused.slice(refused.indexOf(" failed: ") + 9), 160)}.`);
  return clip(parts.join(" "), FACTS_CHARS);
}
