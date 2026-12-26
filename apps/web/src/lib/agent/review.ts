/**
 * The verify stage's second reader. A drafted test card goes, with only the user's own words, to a small model that
 * has not seen the chat: it lists what the user asked for that the card does not hold. The desk's own word lists catch
 * the common gaps; this catches the rest, such as a rule said in an unusual way.
 *
 * It can only add warnings, never change a setting, and every warning must quote words the user actually wrote, so
 * a model that invents one is ignored. It runs on Groq's smaller model or Gemini Flash-Lite, whose free allowances are
 * counted apart from the main chat model's, and is skipped when neither answers in time.
 */
import type { Card } from "../card";
import type { WireMessage } from "../agentTokens";
import type { Meter } from "../meter";
import { withoutCard } from "../research/optionIdea";
import { callAny, freshHealth, pause, targets } from "./providers";

/** The user's own words on a card. A pasted card's rows are left out: they are the card, not a request. */
const ownText = (card: Card) => withoutCard([card.words, card.pasted].filter(Boolean).join("\n"));
import type { Env } from "./types";

/** What the review found missing, or null when no model could do the review. */
export type CardReviewer = (card: Card) => Promise<string[] | null>;

export const REVIEW_PROMPT = `You check a backtest card against a trader's own words. You see only those words and the card.
List every condition the trader asked for that the card does not hold: a filter, an entry or exit detail, a stop, a target, a session, a day, a time or a date rule.
For each, copy the trader's exact words, at most 8 words. Leave out what the card holds, and costs, capital, position size and the in sample split, which the desk sets.
Answer only with JSON: {"missing": ["..."]}. Use an empty list when the card holds everything.`;

/** Shown on the card before each quote the review found. */
export const NOT_ON_CARD = "Not on the card:";
const MAX_FOUND = 5;
const REVIEW_MS = 20_000;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.%:]+/g, " ").trim();

/** Whether the quote is the user's: its words in the same order, or nearly all of its words somewhere in theirs. */
export function quotes(words: string, quote: string): boolean {
  const w = ` ${norm(words)} `, q = norm(quote);
  if (q.length < 3) return false;
  if (w.includes(` ${q} `) || w.includes(q)) return true;
  const parts = q.split(" ").filter((p) => p.length > 2);
  if (parts.length < 2) return false;
  const have = parts.filter((p) => w.includes(` ${p} `)).length;
  return have / parts.length >= 0.8;
}

/** What the review sends: the card as the user sees it, and their words. Never a result: a card has none. */
export function reviewText(card: Card): string {
  const rows = card.rows.map((r) => `- ${r.label}: ${r.value}`).join("\n");
  const left = card.notTested.length ? `\nAlready listed as not tested: ${card.notTested.join("; ")}` : "";
  const code = card.code ? `\nThe card's rule as code:\n${card.code.slice(0, 1_500)}` : "";
  const words = ownText(card).slice(-3_000);
  return `The trader's words:\n${words}\n\nThe card:\n${rows}${left}${code}`;
}

/**
 * The quotes the review found, kept only when they are the user's words and not already on the card's list. Null for
 * a reply that is not the JSON asked for: that is no review, not a review that found nothing. Pure.
 */
export function foundGaps(reply: string, card: Card): string[] | null {
  const m = /\{[\s\S]*\}/.exec(reply);
  if (!m) return null;
  let missing: unknown;
  try {
    missing = (JSON.parse(m[0]) as { missing?: unknown }).missing;
  } catch {
    return null;
  }
  if (!Array.isArray(missing)) return null;
  const words = ownText(card);
  // Long notes, such as the AI written warning, are not quotes and cannot hold one.
  const listed = card.notTested.filter((l) => l.length <= 60).map(norm);
  const held = norm(card.rows.map((r) => r.value).join(" | "));
  const out: string[] = [];
  for (const x of missing) {
    if (typeof x !== "string") continue;
    const q = x.trim().replace(/^["']|["']$/g, "").slice(0, 80);
    const n = norm(q);
    if (!quotes(words, q) || held.includes(n) || listed.some((l) => l.includes(n) || (n.length > 3 && n.includes(l))) || out.some((o) => norm(o) === n)) continue;
    out.push(q);
    if (out.length === MAX_FOUND) break;
  }
  return out;
}

/** The reviewer for one question, on the small free models. It never throws: a review that could not run gives null. */
export function cardReviewer(env: Env, fetcher: typeof fetch = fetch, meter?: Meter): CardReviewer {
  const order = ["groq_small", "gemini_lite"];
  const ts = targets(env).filter((t) => order.includes(t.provider)).sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
  return async (card) => {
    if (!card.words.trim()) return [];
    if (!ts.length) return null;
    const messages: WireMessage[] = [{ role: "system", content: REVIEW_PROMPT }, { role: "user", content: reviewText(card) }];
    try {
      const got = await callAny(ts, freshHealth(), messages, null, fetcher, Date.now() + REVIEW_MS, pause, undefined, meter);
      return got ? foundGaps(got.reply.content, card) : null;
    } catch {
      return null;
    }
  };
}

/** The lines the review added to a card. */
export const reviewed = (card: Card) => card.notTested.filter((x) => x.startsWith(NOT_ON_CARD));

/** The card with the review's finds added to what it says was not tested. */
export const withGaps = (card: Card, gaps: string[]): Card =>
  gaps.length ? { ...card, notTested: [...card.notTested, ...gaps.map((g) => `${NOT_ON_CARD} "${g}"`)] } : card;
