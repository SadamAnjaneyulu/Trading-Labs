/**
 * The test card: what a test will do, shown before anything runs. A model only drafts it. Code says where each part
 * came from, lists what the user asked for that the test cannot hold, and runs it only when the user presses Run.
 * Pure.
 */
import { describeRule, exitSaid, statedSettings, wantsMidTarget, type Template } from "./research/setups";

export type CardTool = "test_idea" | "run_backtest" | "validate_strategy" | "run_python_strategy" | "train_ml_model" | "start_bulk_backtest" | "test_option_idea";
export type CardRow = { label: string; value: string; from: string };
/** One setting the user can change on the card. Its value is always text, as typed. */
export type CardField = { key: string; label: string; kind: "number" | "text" | "choice"; value: string; options?: [string, string][] };
/** Why the card cannot run yet, at the setting to change. `fix` is a likely answer, one press away. */
export type CardProblem = { field: string; text: string; fix?: { label: string; edits: Record<string, string> };
  /** Nothing is wrong with the value: the user has only to take it or change it. */
  confirm?: true };
export type Card = {
  /** Cards that can be changed by hand have these. While a problem is left the card does not run. */
  fields?: CardField[]; problems?: CardProblem[];
  /** The settings the user typed on the card, which their words no longer override. */
  edited?: string[];
  /** The rule read from an old answer the user pasted. */
  pasted?: string;
  /** What changed from the card before it. */
  changes?: string[];
   kind: "card"; id: string; tool: CardTool; args: Record<string, unknown>; words: string; rows: CardRow[]; notTested: string[];
  /** The rule as the model wrote it, when it is not a built in one. */
  code?: string };

export const AI_WRITTEN = "This rule was written by the AI. The desk cannot check that it means what you said: read it, and check the trades after it runs.";

/** A rule or search the model made up: everything it chose is listed, none of it is marked as the user's. */
export function aiRows(args: Record<string, unknown>): { rows: CardRow[]; code?: string } {
  const { code, execution: _costs, market, symbol, timeframe, entry, exit, ...rest } = args;
  const row = (label: string, value: unknown) => ({ label, value: typeof value === "string" ? value : JSON.stringify(value), from: "chosen by the AI" });
  return {
    rows: [
      ...(market || symbol ? [row("Instrument", [market, symbol].filter(Boolean).join("/"))] : []),
      ...(timeframe ? [row("Bars", timeframe)] : []),
      ...(entry ? [row("Entry, as the AI describes it", entry)] : []),
      ...(exit ? [row("Exit, as the AI describes it", exit)] : []),
      ...Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && JSON.stringify(v) !== "{}").map(([k, v]) => row(k.replaceAll("_", " "), v)),
    ],
    ...(typeof code === "string" ? { code } : {}),
  };
}

/** A later card for the same rule and instrument takes this one's place, so an old version is not run by mistake. */
export const replacedBy = (card: Card, later: unknown[]) =>
  later.some((x) => isCard(x) && x.id !== card.id && typeof card.args.template === "string" && x.args.template === card.args.template && x.args.symbol === card.args.symbol);

export const CARD_TEXT = "**Nothing has run yet.** Check the card below. Every part says where it came from. Press Run if it is your rule, or tell me what to change.";

export const isCard = (result: unknown): result is Card => (result as { kind?: unknown } | null | undefined)?.kind === "card";

/** Phrases that ask for something a built in rule has no setting for. */
const UNHELD: { re: RegExp; unless?: Template[]; covered?: (params: Record<string, unknown>) => boolean }[] = [
  { re: /\b(?:high|low)(?:er)?[\s-]*volati\w*(?:[\s-]+days?)?|\bvolatil\w*[\s-]+(?:days?|filter)/gi },
  { re: /\b(?:mon|tues|wednes|thurs|fri)days?\b|\bexpiry(?: day)?s?\b/gi },
  { re: /\b(?:between|after|before|from)\s+\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?(?:\s*(?:and|to|-|till|until)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)?(?![\d%]| ?(?:points?|bars?|years?|months?|days?))/gi, unless: ["time_slot"] },
  { re: /\b(?:max(?:imum)?|only|just|at most)\s+(?:\d+|one|two|three)\s+trades?\b[^.,;\n]{0,20}|\b(?:\d+|one|two|three)\s+trades?\s+(?:a|per)\s+day\b/gi },
  { re: /\btrail(?:ing)?\b[^.,;\n]{0,25}|\bbreak[\s-]?even\b/gi },
  { re: /\b(?:only (?:if|when)|unless|except|skip (?:if|when)|filter)\b[^.,;\n]{0,40}/gi },
  { re: /\b(?:ema|vwap|atr|volume|supertrend|macd|adx|vix|open interest|pivots?|previous day'?s? (?:high|low)|pull[\s-]?back|sweeps?)\b/gi },
  { re: /\brsi\b/gi, unless: ["rsi_reversion"] },
  { re: /\bgaps?\b/gi, unless: ["gap"], covered: (p) => p.gap_filter === "with_gap" },
  { re: /\bopening[\s-]range\b/gi, unless: ["opening_range_breakout"] },
  { re: /\b(?:then|and)\s+(?:moves?|closes?|crosses|comes?|goes)\s+(?:back\s+)?(?:above|below|inside|over|under|into)\b[^.,;()\n]{0,20}/gi, unless: ["ma_cross", "rsi_reversion"] },
  { re: /\b(?:half|partial|scale (?:in|out)|pyramid\w*|re-?entry|second entry)\b/gi },
];

/** Words just before a filter that take it back, as in "remove the gap filter". A "no" is kept: "no trades before 10" is a rule. */
const UNSAID = /\b(?:remove|removing|drop|without|turn off|switch off|take out|get rid of)\s+(?:the\s+|any\s+)?(?:[a-z]+\s+)?$/i;

/**
 * What of a match the words still ask for. "remove the gap filter" names the gap and the filter and asks for neither;
 * "remove gap filter and only when price > 100" still asks for the price condition after it.
 */
function stillAsked(words: string, m: RegExpMatchArray): string {
  const at = m.index ?? 0, text = m[0].trim();
  const before = words.slice(Math.max(0, at - 60), at), taken = UNSAID.exec(before);
  // "Do not remove the VWAP filter" keeps the filter.
  if (!taken || /\b(?:do not|don't|dont|never|not)\s*$/i.test(before.slice(0, taken.index))) return text;
  if (/^\s*filter\b/i.test(words.slice(at + m[0].length))) return "";
  const rest = /^filter\b(.*)$/is.exec(text)?.[1].replace(/^[\s,]*(?:and|then|but|also)?\s*/i, "").trim();
  // Only a condition of its own is kept, not "and test it".
  return rest === undefined ? text : /^(?:only (?:if|when)|unless|except|skip (?:if|when))\b/i.test(rest) ? rest : "";
}

export function notTested(words: string, template: Template, params: Record<string, unknown> = {}): string[] {
  const found = UNHELD.filter((u) => !u.unless?.includes(template) && !u.covered?.(params))
    .flatMap((u) => [...words.matchAll(u.re)].map((m) => stillAsked(words, m)).filter(Boolean));
  return [...new Set(found.map((f) => f.toLowerCase()))].slice(0, 8);
}

export const numbers = (text: string) => [...text.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));

/** Settings a textbook gives, so a value nobody typed is a known default and not a guess. */
export const TEXTBOOK: Partial<Record<Template, number[]>> = { band_fade: [20, 2], rsi_reversion: [14, 30, 70] };
/** Who else may have given a value: an old answer the user pasted, or a hand edit on the card. */
export type Given = { pasted?: string; typed?: number[]; textbook?: number[] };
export const FROM_PASTE = "from your paste, check it", YOU_SET = "you set this", BY_AI = "chosen by the AI";
/** Shown in the warning color: nobody asked for this value. */
export const unasked = (from: string) => from.startsWith("filled") || from.startsWith(BY_AI) || from === FROM_PASTE || from === "default";

/** Who gave the numbers in a text: the user, unless one of them is nowhere in what they wrote or typed. */
export function sourceOf(text: string, words: string, given: Given = {}): string {
  const mine = new Set(numbers(words)), pasted = new Set(numbers(given.pasted ?? "")), set = new Set(given.typed ?? []);
  const rest = [...new Set(numbers(text).filter((n) => !mine.has(n)))];
  const loose = rest.filter((n) => !set.has(n) && !pasted.has(n));
  if (loose.length) return `${loose.every((n) => given.textbook?.includes(n)) ? "filled in" : BY_AI}: ${loose.join(", ")}`;
  return rest.some((n) => set.has(n)) ? YOU_SET : rest.length ? FROM_PASTE : "your words";
}

export function ruleRows(template: Template, params: Record<string, unknown>, words: string, given: Given & { edited?: string[];
  /** An entry number worked out from the words, such as the bars in "15 minutes". */
  worked?: number } = {}): CardRow[] {
  const { entry, exit } = describeRule(template, params);
  const touched = (...keys: string[]) => keys.some((k) => given.edited?.includes(`params.${k}`));
  const typed = (given.edited ?? []).map((k) => Number(params[k.replace("params.", "")])).filter(Number.isFinite);
  const all = { ...given, typed, textbook: TEXTBOOK[template] };
  const said = statedSettings(words), side = params.direction ?? "both";
  // A target in words, such as the middle of the band, has no number to look for.
  const mid = params.target_type === "mid" && !wantsMidTarget(words);
  const exitFrom = !exit ? "filled in" : touched("stop_type", "target_type", "stop_value", "target_value", "intraday") ? YOU_SET
    : mid && !wantsMidTarget(given.pasted ?? "") ? `${BY_AI}: the middle of the band`
    : sourceOf(exit, words, all) !== "your words" ? sourceOf(exit, words, all)
    : mid ? FROM_PASTE : exitSaid(template, words) ? "your words" : exitSaid(template, given.pasted ?? "") ? FROM_PASTE : "filled in";
  return [
    { label: "Entry", value: entry, from: sourceOf(entry, `${words}\n${given.worked ?? ""}`, all) },
    { label: "Exit", value: exit || "none", from: exitFrom },
    { label: "Side", value: side === "both" ? "long and short" : `${String(side)} only`, from: touched("direction") ? YOU_SET : said.direction ? "your words" : side === "both" ? "filled in" : BY_AI },
  ];
}

/** Whether the instrument is one the user named. */
export function instrumentFrom(symbol: string, words: string, given: { pasted?: string; edited?: string[] } = {}): string {
  if (given.edited?.includes("instrument")) return YOU_SET;
  const base = symbol.replace(/USD[TC]$/i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nicknames: Record<string, string> = { BANKNIFTY: "bank[\\s-]?nifty", BTC: "btc|bitcoin", ETH: "eth|ethereum", SOL: "sol|solana" };
  const re = new RegExp(`(?<![a-z0-9]${symbol === "NIFTY" ? "|bank[\\s-]?" : ""})(?:${nicknames[base] ?? base})(?:usd[tc])?(?![a-z0-9])`, "i");
  return re.test(words) ? "your words" : re.test(given.pasted ?? "") ? FROM_PASTE : BY_AI;
}
