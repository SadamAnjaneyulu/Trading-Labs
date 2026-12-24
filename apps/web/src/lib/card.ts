/**
 * The test card: what a test will do, shown before anything runs. A model only drafts it. Code says where each part
 * came from, lists what the user asked for that the test cannot hold, and runs it only when the user presses Run.
 * Pure.
 */
import { describeRule, statedSettings, type Template } from "./research/setups";

export type CardTool = "test_idea" | "run_backtest" | "validate_strategy";
export type CardRow = { label: string; value: string; from: string };
export type Card = { kind: "card"; id: string; tool: CardTool; args: Record<string, unknown>; words: string; rows: CardRow[]; notTested: string[] };

export const CARD_TEXT = "**Nothing has run yet.** Check the card below. Every part says where it came from. Press Run if it is your rule, or tell me what to change.";

export const isCard = (result: unknown): result is Card => (result as { kind?: unknown } | null | undefined)?.kind === "card";

/** Phrases that ask for something a built in rule has no setting for. */
const UNHELD: { re: RegExp; unless?: Template[] }[] = [
  { re: /\b(?:mon|tues|wednes|thurs|fri)days?\b|\bexpiry(?: day)?s?\b/gi },
  { re: /\b(?:between|after|before|from)\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?(?:\s*(?:and|to|-|till|until)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)?(?![\d%]| ?(?:points?|bars?|years?|months?|days?))/gi, unless: ["time_slot"] },
  { re: /\b(?:max(?:imum)?|only|just|at most)\s+(?:\d+|one|two|three)\s+trades?\b[^.,;\n]{0,20}|\b(?:\d+|one|two|three)\s+trades?\s+(?:a|per)\s+day\b/gi },
  { re: /\btrail(?:ing)?\b[^.,;\n]{0,25}|\bbreak[\s-]?even\b/gi },
  { re: /\b(?:only (?:if|when)|unless|except|skip (?:if|when)|filter)\b[^.,;\n]{0,40}/gi },
  { re: /\b(?:ema|vwap|atr|volume|supertrend|macd|adx|vix|open interest|pivots?|previous day'?s? (?:high|low)|pull[\s-]?back|sweeps?)\b/gi },
  { re: /\brsi\b/gi, unless: ["rsi_reversion"] },
  { re: /\bgaps?\b/gi, unless: ["gap"] },
  { re: /\bopening[\s-]range\b/gi, unless: ["opening_range_breakout"] },
  { re: /\b(?:half|partial|scale (?:in|out)|pyramid\w*|re-?entry|second entry)\b/gi },
];

export function notTested(words: string, template: Template): string[] {
  const found = UNHELD.filter((u) => !u.unless?.includes(template)).flatMap((u) => [...words.matchAll(u.re)].map((m) => m[0].trim()));
  return [...new Set(found.map((f) => f.toLowerCase()))].slice(0, 8);
}

const numbers = (text: string) => [...text.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));

/** "your words" when every number in the text was typed by the user; else the ones that were filled in. */
export function sourceOf(text: string, words: string): string {
  const typed = new Set(numbers(words));
  const filled = [...new Set(numbers(text).filter((n) => !typed.has(n)))];
  return filled.length ? `filled in: ${filled.join(", ")}` : "your words";
}

export function ruleRows(template: Template, params: Record<string, unknown>, words: string): CardRow[] {
  const { entry, exit } = describeRule(template, params);
  const said = statedSettings(words);
  return [
    { label: "Entry", value: entry, from: sourceOf(entry, words) },
    { label: "Exit", value: exit || "none", from: exit ? sourceOf(exit, words) : "filled in" },
    { label: "Side", value: String(params.direction ?? "both"), from: said.direction ? "your words" : "filled in" },
  ];
}
