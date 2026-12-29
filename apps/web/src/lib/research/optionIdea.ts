/**
 * The settings of an option buy on an opening range break, read from the user's own words. What the words do not give
 * is a desk default, named as one on the card, never a value a model chose. Pure, unit tested.
 */
import type { CardField, CardRow } from "@/lib/card";
import { namedIndices, plainWords, rangeBars, statedParams, statedSettings, WITH_GAP } from "./setups";

export type OptionSettings = {
  underlying: "NIFTY" | "BANKNIFTY";
  range_minutes: number;
  signal_minutes: number;
  window_minutes: number;
  direction: "both" | "long" | "short";
  gap_filter: "none" | "with_gap";
  target_r: number;
  expiry_day: "same" | "next";
  exit_time: string;
  slippage_points: number;
  capital: number;
};
export const OPTION_KEYS = ["range_minutes", "signal_minutes", "window_minutes", "direction", "gap_filter", "target_r", "expiry_day", "exit_time", "slippage_points", "capital"] as const;

/** The desk's defaults for what the words leave out. Each one is shown as a default on the card. */
const DEFAULTS = { window_minutes: 375, direction: "both", gap_filter: "none", expiry_day: "same", exit_time: "15:20", capital: 100_000 } as const;
export const SLIPPAGE: Record<OptionSettings["underlying"], number> = { NIFTY: 1, BANKNIFTY: 2 };
/** Rupees a point for one lot, the lot sizes of the Dec 2026 contracts. */
export const OPTION_LOT: Record<OptionSettings["underlying"], number> = { NIFTY: 65, BANKNIFTY: 30 };

/** An option trade this tool can test: buying the call or the put on a break of the opening range. */
export const OPTION_BUY = /\b(?:buy|buying|long)\b[^.\n]{0,40}\b(?:calls?|puts?|ce|pe)\b|\b(?:calls?|puts?|ce|pe)\b[^.\n]{0,20}\b(?:buy|buying)\b/i;
const NOT_THIS = /\b(?:sell|selling|short|write|writing)\b[^.\n]{0,30}\b(?:calls?|puts?|ce|pe|options?|straddles?|strangles?)\b|straddle|strangle|condor|butterfly|spread|\botm\b|\bitm\b|\d{4,6}\s*(?:ce|pe)\b/i;

/** Selling an option: the option test only buys. */
const SELLS = /\b(?:sell|selling|sold|short|shorting|write|writing)\b[^.\n]{0,30}\b(?:calls?|puts?|ce|pe|options?|straddles?|strangles?)\b/i;

/**
 * Which option trade the user asked for last: their newest line that names one decides, so "now sell the call
 * instead" after a buy is a sell, and a pasted card's Trade row is a buy. Null when no line names one. Pure.
 */
export function lastOptionAsk(words: string): "buy" | "sell" | null {
  for (const line of words.split("\n").reverse()) {
    if (SELLS.test(line)) return "sell";
    if (OPTION_BUY.test(line)) return "buy";
  }
  return null;
}

/** Whether the words ask for the one option trade this tool can test. */
export const optionBuyAsked = (words: string) => OPTION_BUY.test(words) && !NOT_THIS.test(words);

const minutesOf = (n: string, unit: string) => Math.round(Number(n) * (/^h/i.test(unit) ? 60 : 1));

export type Read = { settings: Partial<OptionSettings>; from: Partial<Record<keyof OptionSettings, string>>; missing: string[] };

/** Said beside a setting read from a test card the user pasted back. */
export const FROM_CARD = "from your pasted card";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The settings of a test card the user copied and pasted back, read from its rows: a label with its source in
 * brackets, then the value on the next line. Pure.
 */
export function cardSettings(raw: string): Partial<OptionSettings> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(OPTION_SHOWN) as (keyof OptionSettings)[]) {
    // The newest card wins: a later paste is the user's revision of an earlier one.
    const m = [...raw.matchAll(new RegExp(`^\\s*${escape(OPTION_SHOWN[k])}\\s*\\([^)\\n]*\\)\\s*\\n\\s*([^\\n]+?)\\s*$`, "gim"))].at(-1);
    if (!m) continue;
    const value = m[1].trim();
    const choice = CHOICES[k]?.find(([, name]) => name.toLowerCase() === value.toLowerCase())?.[0];
    // A value the test cannot use is kept as written, so the card shows a problem there and Run stays off,
    // rather than a default taking its place unseen.
    if (CHOICES[k]) out[k] = choice ?? value;
    else if (k === "exit_time") out[k] = /^\d{1,2}:\d\d$/.test(value) ? value.padStart(5, "0") : value;
    else out[k] = Number(value.replaceAll(",", ""));
  }
  return out as Partial<OptionSettings>;
}

/** The Trade row the card writes. The only trade this tool tests. */
export const TRADE = "buy the at the money call on a close above the range, the put on a close below it, nearest expiry, one lot";

/** Said when the index is one the option test has no prices for. */
export const OTHER_INDEX = "an index the option test has prices for (Nifty 50 or Nifty Bank)";

/** The Stop row the card writes. The only stop this tool tests. */
export const STOP = "the other side of the range, on the index";

const lastRow = (raw: string, label: string) => [...raw.matchAll(new RegExp(`^\\s*${label}\\s*\\([^)\\n]*\\)\\s*\\n\\s*([^\\n]+?)\\s*$`, "gim"))].at(-1)?.[1];

/**
 * Whatever the newest pasted card's Trade and Stop rows say beyond what the card writes, such as a condition the
 * user typed into one, so it can be checked like the user's other words. Pure.
 */
export function tradeEdit(raw: string): string {
  const trade = lastRow(raw, "Trade")?.replace(TRADE, "").trim() ?? "";
  const stop = lastRow(raw, "Stop")?.replace(STOP, "").trim() ?? "";
  return [trade, stop].filter(Boolean).join("\n");
}

/** The labels of an option card's rows, as optionRows writes them. */
const CARD_LABELS = () => [...Object.values(OPTION_SHOWN), "Trade", "Stop", "Charges", "Held back"];

/**
 * The words without the rows of a pasted option card, so its labels and values are not read as conditions or
 * settings in the user's own words. Only rows with a card label and its source in brackets go. Pure.
 */
export function withoutCard(raw: string): string {
  const labels = CARD_LABELS().map(escape).join("|");
  return raw.replace(new RegExp(`^\\s*(?:${labels})\\s*\\([^)\\n]*\\)\\s*\\n[^\\n]*$`, "gim"), "")
    .replace(/^\s*(?:change|you|test card|check before you run:?)\s*$/gim, "");
}

/** What the words give. `from` says, for each setting, that it is the user's. */
export function readOption(raw: string): Read {
  const said = plainWords(raw), s: Partial<OptionSettings> = {}, from: Read["from"] = {}, missing: string[] = [];
  const pasted = cardSettings(raw);
  const card = Object.keys(pasted).length >= 3;
  // With a pasted card, only the words outside its rows are read as the user's: its labels and values are not prose.
  // Only what the user wrote after the newest card can change it: earlier words were the rule before it.
  const rows = card ? [...raw.matchAll(new RegExp(`^\\s*(?:${CARD_LABELS().map(escape).join("|")})\\s*\\([^)\\n]*\\)\\s*\\n[^\\n]*$`, "gim"))] : [];
  const after = rows.length ? raw.slice((rows.at(-1)!.index ?? 0) + rows.at(-1)![0].length) : raw;
  const words = card ? plainWords(withoutCard(after)) : said;
  // A pasted stop that is not the one the option test holds is a stop the test cannot run.
  // Only the card's own Stop row, word for word, is the stop the test holds: anything added, such as a trail, is not.
  const stopRow = card ? lastRow(raw, "Stop") : undefined;
  const otherStop = stopRow !== undefined && stopRow.trim().toLowerCase() !== STOP;
  const mine = (k: keyof OptionSettings, v: unknown) => { (s as Record<string, unknown>)[k] = v; from[k] = "your words"; };
  const named = namedIndices(words);
  const on = named.find((x) => x.symbol === "NIFTY" || x.symbol === "BANKNIFTY") ?? named[0];
  // Another index is kept as named, so the card says the test has no prices for it rather than testing Nifty.
  if (on) mine("underlying", on.symbol);
  const range = rangeBars(words, 1);
  // "The first 1 hour range" names a range in hours, which the minute reader does not see.
  const hours = /\b(\d+(?:\.\d+)?)\s*-?\s*(?:hours?|hrs?|h)\s+(?:opening\s+)?range\b/i.exec(words);
  if (range && !("error" in range)) mine("range_minutes", range.minutes);
  else if (!range && hours) mine("range_minutes", Math.round(Number(hours[1]) * 60));
  else missing.push("how long the opening range is");
  const window = [...words.matchAll(/\b(?:next|within|in\s+the\s+next)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/gi)].at(-1);
  if (window) mine("window_minutes", minutesOf(window[1], window[2]));
  const p = statedParams("opening_range_breakout", words, 1).params;
  if (p.target_type === "r") mine("target_r", Number(p.target_value));
  else missing.push("the target");
  if (p.stop_type !== "range") missing.push("the stop at the other side of the range");
  // Option words name the side by the option: "calls only" is the long side, "puts only" the short.
  const side = statedSettings(words).direction
    ?? (/\b(?:calls?\s+only|only\s+(?:the\s+|buy\s+)?calls?|no\s+puts)\b/i.test(words) ? "long"
      : /\b(?:puts?\s+only|only\s+(?:the\s+|buy\s+)?puts?|no\s+calls)\b/i.test(words) ? "short" : undefined);
  if (side) mine("direction", side);
  if (WITH_GAP.test(words)) mine("gap_filter", "with_gap");
  // "Remove the gap filter" asks for every day, also over a pasted card that had one. "Do not remove it" does not.
  else if (/\b(?:remove|drop|without|turn off|switch off|no)\s+(?:the\s+)?gap\s+filter\b/i.test(words) && !/\b(?:do not|don't|dont|never|not)\s+(?:remove|drop|turn off|switch off)\s+(?:the\s+)?gap\s+filter\b/i.test(words))
    mine("gap_filter", "none");
  if (card) {
    // A pasted card is the user's rule as they saw it: what the words alone did not give comes from its rows.
    for (const [k, v] of Object.entries(pasted) as [keyof OptionSettings, unknown][]) {
      if (from[k]) continue;
      (s as Record<string, unknown>)[k] = v;
      from[k] = FROM_CARD;
    }
    // The card holds a setting only when the words outside it do not ask for another kind, such as a stop in points:
    // the option test's stop is always the other side of the range and its target is in R.
    const held = (m: string) => (m === "the target" ? s.target_r !== undefined && (p.target_type === undefined || p.target_type === "r")
      : m === "how long the opening range is" ? s.range_minutes !== undefined : p.stop_type === undefined && !otherStop);
    missing.splice(0, missing.length, ...missing.filter((m) => !held(m)));
  }
  return { settings: s, from, missing };
}

/** Every setting: the user's, then the card's hand edits, then the desk's defaults, with where each came from. */
export function optionSettings(words: string, edited: Partial<Record<string, unknown>> = {}): { settings: OptionSettings; from: Record<string, string>; missing: string[] } {
  const read = readOption(words);
  const from: Record<string, string> = { ...read.from };
  const out: Record<string, unknown> = { ...read.settings };
  for (const [k, v] of Object.entries(edited)) if (v !== undefined && v !== "") { out[k] = v; from[k] = "you set this"; }
  const underlying = (out.underlying === "BANKNIFTY" ? "BANKNIFTY" : "NIFTY") as OptionSettings["underlying"];
  const missing = [...read.missing];
  if (out.underlying !== undefined && out.underlying !== "NIFTY" && out.underlying !== "BANKNIFTY") missing.push(OTHER_INDEX);
  if (!from.underlying) from.underlying = "filled in: Nifty";
  const range = Number(out.range_minutes) || 0;
  const fill = (k: keyof OptionSettings, v: unknown, why: string) => { if (out[k] === undefined) { out[k] = v; from[k] = `filled in: ${why}`; } };
  fill("signal_minutes", range || 5, "breaks judged on bars as long as the range");
  fill("window_minutes", DEFAULTS.window_minutes, "any time in the session");
  fill("direction", DEFAULTS.direction, "calls and puts");
  fill("gap_filter", DEFAULTS.gap_filter, "any day");
  fill("expiry_day", DEFAULTS.expiry_day, "the expiring contract on expiry day");
  fill("exit_time", DEFAULTS.exit_time, "before the 15:25 square off");
  fill("slippage_points", SLIPPAGE[underlying], "an assumption");
  fill("capital", DEFAULTS.capital, "for return and drawdown");
  return { settings: { ...(out as OptionSettings), underlying, range_minutes: range }, from, missing };
}

/** The card label of each setting. */
export const OPTION_SHOWN: Record<keyof OptionSettings, string> = {
  underlying: "Index", range_minutes: "Opening range, minutes", signal_minutes: "Break judged on bars of, minutes", window_minutes: "Break must close within, minutes after the range",
  direction: "Side", gap_filter: "Gap", target_r: "Target, times the risk on the index", expiry_day: "On an expiry day", exit_time: "Sold by, India time",
  slippage_points: "Slippage, premium points a fill", capital: "Capital, rupees",
};
const CHOICES: Partial<Record<keyof OptionSettings, [string, string][]>> = {
  underlying: [["NIFTY", "Nifty 50"], ["BANKNIFTY", "Nifty Bank"]],
  direction: [["both", "Calls and puts"], ["long", "Calls only"], ["short", "Puts only"]],
  gap_filter: [["none", "Any day, either side"], ["with_gap", "Only the side of the opening gap"]],
  expiry_day: [["same", "Buy the expiring contract"], ["next", "Buy the next expiry"]],
};
const shown = (k: keyof OptionSettings, v: unknown) => (v === undefined || v === null || Number.isNaN(v) ? "blank" : CHOICES[k]?.find(([x]) => x === String(v))?.[1] ?? String(v));

export function optionRows(s: OptionSettings, from: Record<string, string>): CardRow[] {
  return [
    { label: "Trade", value: TRADE, from: "fixed by this test" },
    ...(Object.keys(OPTION_SHOWN) as (keyof OptionSettings)[]).map((k) => ({ label: OPTION_SHOWN[k], value: shown(k, s[k]), from: from[k] ?? "your words" })),
    { label: "Stop", value: STOP, from: "fixed by this test" },
    { label: "Charges", value: "Zerodha's published option charges, Dec 2026 rates", from: "published charges" },
  ];
}

export function optionFields(s: OptionSettings): CardField[] {
  return (Object.keys(OPTION_SHOWN) as (keyof OptionSettings)[]).map((k) => ({
    key: `params.${k}`, label: OPTION_SHOWN[k], kind: CHOICES[k] ? "choice" : k === "exit_time" ? "text" : "number", value: String(s[k]), ...(CHOICES[k] ? { options: CHOICES[k] } : {}),
  }));
}
