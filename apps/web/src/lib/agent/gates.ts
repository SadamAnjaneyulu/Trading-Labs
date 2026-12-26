/**
 * The verify stage's checks on a model's reply, and the one note each may send back. A free model often asks a
 * question when the rule is whole, says a test is running when none started, or calls a market question off topic.
 * Each check fires at most once per question; after that the desk acts from the user's words or says plainly that
 * nothing ran. Pure.
 */
import { allStocksCall, bandPlan, plainWords, readyToRun, saysRun, setupsNamed, wantsAllStocks, type Template } from "../research/setups";
import { ownMessages, ownWords, pastedRule } from "../pasted";
import { studyNote } from "../studyAsk";
import { wholeRule } from "../wholeRule";
import type { ChatMessage } from "./types";

/** Said to a model that asked questions when the message already held a whole strategy. Once per question. */
export const NUDGE = "[App note, not from the user. The message names a standard setup and its exit, so nothing about the rule is missing. Call test_idea now. Ask only if the instrument or bar size is missing, or a rule truly means two things.]";

/** Said to a model that asked about a rule whose setup is named but which has gaps: the card shows them for the user to fill. */
export const NUDGE_CARD = "[App note, not from the user. Their rule goes on a card, which they check and complete before anything runs. Call test_idea now with all they said, and what they picked from your options. Leave out what is missing: the card asks for it.]";

/** Said to a model that answered a request for every stock without running anything. */
export const NUDGE_ALL = "[App note, not from the user. test_idea runs the opening range breakout on every stock in one call: market nse, symbol ALL. Call it now. Never say one stock at a time. If some other rule was asked, say only the opening range breakout runs across all stocks.]";

/** Said once to a model that wrote that a test was running when it had started none. */
export const NUDGE_RAN = "[App note, not from the user. You wrote that a test is running, but no test tool was called. Call it now, or say plainly that nothing ran and why.]";
export const CLAIMS_RUN = /\brunning (the |your )?(back[\s-]?)?tests?\b|\bI (will|am going to) now (run|execute)\b|\bI(['’]m| am) (now )?(running|executing)\b|\bI will run `?test_idea/i;
export const NOTHING_RAN = "No test ran. The model said it was running one and did not. Send your message again.";

/** Said once to a model that called a market question out of scope. */
export const NUDGE_SCOPE = "[App note, not from the user. This message is about markets, so it is in scope. Answer it with your tools. If no tool can measure what is asked, say so plainly and offer the closest study you can run.]";
export const MARKET_WORDS = /\b(nifty|sensex|bank ?nifty|nq|nasdaq|stocks?|btc|bitcoin|backtest)\b/i;
/** Asks to leave days out, or keep only some, by how much the market is moving. No built in test can do that yet. */
export const VOLATILITY_FILTER = /^(?=.*\b(?:volati\w*|volatize))(?=.*\b(?:only|filter|eliminat\w*|skip\w*|exclud\w*|remov\w*|avoid\w*|optimi[sz]\w*)\b)/is;
export const NO_VOLATILITY_FILTER = "**Nothing ran.** The built in tests cannot yet leave days out by volatility, so no result would include that filter. A tested run does show its calm and volatile days separately, in the market state table. I can run your rule again without the filter, or the filter can be built first. It has to use only days before each trade, never the middle value of the whole sample, which would peek at the future.";
/** The answer is a letter or number picked from the options the last reply offered. */
export const picked = (history: ChatMessage[]) => PICKS.test(history.at(-1)?.content ?? "") && /(?:^|\s)\(?[A1][).]\s/.test(history.at(-2)?.content ?? "");

/** Shown when the card was filled without a model. */
export const FROM_WORDS = "I filled this card from your words alone, without an AI model.";
export const MODELS_DOWN = "The free AI models did not answer, so I filled this card from your words alone.";
export const TEST_WORDS = /\b(back[\s-]?test|test|strategy|stop|sl|target|entry|breakout|rule)\b/i;
export const ASKS = /\?|\bwhich option\b|let me know|\boption [A-D]\b/i;
/** It asked, or called the message off topic, instead of working. */
export const holdsBack = (content: string) => ASKS.test(content) || content.trim() === "OUT_OF_SCOPE" || WRITES_CALL.test(content);
/** A tool call typed out as text, which starts nothing. */
export const WRITES_CALL = /"(?:symbol|template|timeframe|params)"\s*:|\btest_idea\s*[({]/;

/** A rule the desk drafts from the user's words alone, so no model is asked and none of the free allowance is used. */
export function draftsAlone(history: ChatMessage[]): Template | null {
  const newest = history.at(-1)?.content ?? "";
  // After an answer that drafted or ran something, new words may be about that.
  if (EXPLAINS.test(newest) || history.some((m) => m.role === "assistant" && /\(run id|card drafted, not run/.test(m.content))) return null;
  return wholeRule(ownWords(history).join("\n"));
}
/** Whether the chat answers this without a model. The model test leaves such questions out. */
export const needsNoModel = (history: ChatMessage[]) =>
  allStocksCall(history.filter((m) => m.role === "user").map((m) => m.content)) !== null || bandPlan(ownMessages(history)) !== null || draftsAlone(history) !== null;

/** A question about a setup, not a request to test it. */
export const EXPLAINS = /^\s*(what|why|how|when|which|who|explain|tell me|is|are|does|did)\b/i;
export const PICKS = /^\s*(?:[a-d]|\d)\b[\s.),]*(?:$|and\b)/i;

/**
 * What to tell a model, once, that answers a request with a question although the desk can go on. `card` is true for a
 * rule: if the model still asks, the card is filled from the user's words. Used by the chat and by the model test alike.
 */
export function reminderFor(history: ChatMessage[]): { note: string; card: boolean } | null {
  const newest = history[history.length - 1].content;
  if (wantsAllStocks(newest)) return { note: NUDGE_ALL, card: false };
  const said = plainWords([pastedRule(history), ...ownWords(history)].join("\n"));
  // After a test has run, the newest words may be about its result.
  const tested = history.some((m) => m.role === "assistant" && /\(run id/.test(m.content));
  const goOn = newest.length < 120 && (saysRun(newest) || /\b(test|run)\b/i.test(newest));
  const pasted = pastedRule([{ role: "user", content: newest }]) !== "";
  if (readyToRun(newest) || (!tested && readyToRun(said) && (goOn || pasted))) return { note: NUDGE, card: true };
  const study = studyNote(newest);
  if (study) return { note: study, card: false };
  const gaps = !tested && !EXPLAINS.test(newest) && setupsNamed(said).length === 1 && (goOn || pasted || PICKS.test(newest) || TEST_WORDS.test(newest));
  return gaps ? { note: NUDGE_CARD, card: true } : null;
}

/** What to do with one model reply. The loop acts on it; nothing else decides. */
export type Verdict =
  /** Send a note back and ask the same model again. */
  | { do: "nudge"; note: string; mark: "nudged" | "rescoped" | "reminded" }
  /** Fill the card from the user's words: the model would not. */
  | { do: "card" }
  /** Answer in these words. */
  | { do: "say"; text: string }
  /** The reply's words are the answer. */
  | { do: "answer" }
  /** Run the tool calls. */
  | { do: "act" };

export type VerifyState = { nudged: boolean; rescoped: boolean; reminded: boolean; last: boolean; anyStep: boolean; testedNew: boolean; queued: boolean };

/**
 * The checks, in order. `scope` is the desk's refusal for a message the model called off topic, `nothingRan` the line
 * for a run claimed and not made.
 */
export function verify(reply: { content: string; calls: number }, history: ChatMessage[], s: VerifyState,
  r: { reminder: { note: string; card: boolean } | null; everyStock: boolean; scope: string; nothingRan: string; mayNudge: boolean }): Verdict {
  const { content, calls } = reply;
  const asked = history[history.length - 1].content;
  if (content.trim() === "OUT_OF_SCOPE" && !(r.mayNudge && !calls)) {
    // A small model sometimes refuses a market question. One that plainly names the market is asked again.
    if (!s.rescoped && !s.last && (MARKET_WORDS.test(asked) || picked(history))) return { do: "nudge", note: NUDGE_SCOPE, mark: "rescoped" };
    // A pick from the desk's own question is never off topic.
    return { do: "say", text: picked(history) ? "I could not act on that choice. Say in a few words what you want changed, for example \"make the target 3 times the risk\"." : r.scope };
  }
  if (!calls && r.mayNudge && r.reminder && (r.everyStock || holdsBack(content))) return { do: "nudge", note: r.reminder.note, mark: "nudged" };
  // Saying a test is running does not run one.
  if (!calls && CLAIMS_RUN.test(content) && !s.testedNew && !s.queued) {
    if (s.reminded || s.last) return { do: "say", text: r.nothingRan };
    return { do: "nudge", note: NUDGE_RAN, mark: "reminded" };
  }
  // Told that nothing is missing, it still asks: the words are enough for the card.
  if (!calls && s.nudged && r.reminder?.card && !s.anyStep && (ASKS.test(content) || WRITES_CALL.test(content))) return { do: "card" };
  if (!calls || s.last) return { do: "answer" };
  return { do: "act" };
}
