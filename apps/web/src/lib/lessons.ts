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
