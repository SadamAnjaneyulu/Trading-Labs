/**
 * Lessons are the user's own corrections about how to read a request or use a tool. They are never about results:
 * a model that remembers what made money would be fitting the past from one chat to the next. Pure.
 */
export const MAX_LESSON = 200;

const ABOUT_RESULTS = /\b(sharpe|sortino|profit(able|s|ability)?|profit factor|win[\s-]?rate|draw[\s-]?down|p&l|pnl|edge|alpha|best|works?|worked|(made|makes|lost|loses?) money)\b|\d+(\.\d+)?\s*%\s*(annual\s+|total\s+)?returns?\b/i;

/** Why a lesson cannot be saved, or null when it can. */
export function refusedLesson(text: string): string | null {
  const t = text.trim();
  if (t.length < 8) return "Say what was misread, in a few words.";
  if (t.length > MAX_LESSON) return `Keep it under ${MAX_LESSON} characters.`;
  if (ABOUT_RESULTS.test(t)) return "Lessons are about how to read your requests, not about what made money. The agent must not carry results between chats.";
  return null;
}

const COMMON = new Set("the a an and or of to in on for with at by is are was be it its this that these those i you we me my your our want wanna test please can do run how what when then from as not no if".split(" "));
const words = (s: string) => new Set((s.toLowerCase().match(/[a-z]{2,}|\d+(?:\.\d+)?/g) ?? []).filter((w) => !COMMON.has(w)));

export type Lesson = { asked: string; text: string };

/** At most three lessons whose request or wording shares two words or more with this one. */
export function relevantLessons(lessons: Lesson[], question: string): string[] {
  const q = words(question);
  return lessons
    .map((l) => ({ text: l.text, shared: [...words(`${l.asked} ${l.text}`)].filter((w) => q.has(w)).length }))
    .filter((l) => l.shared >= 2)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, 3)
    .map((l) => l.text);
}

/** Most standing rules sent with one request, newest first. */
export const MAX_STANDING = 5;

/** "From now on ...", "by default ...", "remember ...": the user setting a rule for every later request. */
const STANDING = /^\s*(?:from now on|going forward|by default|remember(?: that| this)?|standing rule|always remember)\b[\s,:]*/i;

/**
 * The rule a message sets for every later request, in the user's own words, or null when it sets none. The rule
 * still has to pass refusedLesson, so a rule about results is never kept. Pure.
 */
export function standingRule(message: string): string | null {
  const t = message.trim();
  if (!STANDING.test(t) || t.length > MAX_LESSON) return null;
  return t;
}

/** A rule that states what a test found, such as "Sharpe was 2" or "it made money". Naming a metric to show is fine. */
const STATES_RESULT = /\b(?:sharpe|sortino|profit factor|pf|win[\s-]?rate|return|drawdown|dd)\b\s*(?:of|was|is|were|at|=|:)?\s*-?\d|\b(?:made|makes|lost|loses?) money\b|\b(?:it|this|that) (?:works?|worked)\b|\d+(?:\.\d+)?\s*%\s*(?:annual\s+|total\s+)?returns?\b/i;

/** Why a standing rule cannot be kept, or null when it can. A rule may name metrics to show, never a result. Pure. */
export function refusedRule(text: string): string | null {
  const t = text.trim();
  if (t.length < 8 || t.length > MAX_LESSON) return refusedLesson(t);
  return STATES_RESULT.test(t) ? "A standing rule can say how to work, not what a test found. The agent must not carry results between chats." : null;
}

/** The user's standing rules, newest first, each marked so the model reads it as one. */
export function standingLessons(lessons: (Lesson & { always?: boolean })[]): string[] {
  return lessons.filter((l) => l.always).slice(0, MAX_STANDING).map((l) => `Standing rule: ${l.text}`);
}
