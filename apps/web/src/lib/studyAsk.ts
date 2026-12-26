/**
 * Reads whether a message plainly asks for a study of how a market behaves, so a model that asks for settings the desk
 * fills in, or calls the question off topic, can be told what to call. Pure.
 */
import { readyToRun, setupsNamed } from "./research/setups";

/** One instrument moving with, before or after another. */
export const COMPARES = /\b(correlat\w*|co-?integrat\w*|beta|relationship between|leads?\b.{0,30}\blags?|lead[ -]lag|moves? (with|before|together)|(do|does|did|is|which)\b.{0,40}\b(lead(s|ing)?|lag(s|ging)?)\b)/i;
/** What a normal day looks like. */
export const DAY_SHAPE = /\b(daily range|average (daily )?(range|move)|gap (fill|stat)\w*|how often|hurst|mean[ -]revert\w*|random walk)/i;
const BY_CLOCK = /\btime[ -]of[ -]day\b|\bseasonal\w*|\b(bias|bais)\b|\b(returns?|retruns?|moves?)\b.{0,30}\bevery \d+\s*-?\s*m(in|ins|inutes?)?\b/i;
const NAMED_MARKET = /\b(nifty|sensex|bank ?nifty|btc\w*|bitcoin|eth\w*|ethereum|sol-?usd\w*|dogecoin)\b/i;
const CAPITALS = /\b(?!SMA|EMA|RSI|ORB|USD|NSE|BSE)[A-Z][A-Z&-]{2,}\b/;

const START = "[App note, not from the user. This is a study of a market, so it is in scope, and nothing is missing.";
const END = "Dates: only ones the user gave, but crypto always needs a start, one year ago when none was given. Leave out other settings the user did not give and never ask for them. Ask only if the instrument is truly unclear.]";

/** What to tell the model, or null when the words are not plainly a study of a named market. */
export function studyNote(words: string): string | null {
  if (!NAMED_MARKET.test(words) && !CAPITALS.test(words)) return null;
  if (readyToRun(words) || setupsNamed(words).length || /\b(back[\s-]?test|stop|target|entry)\b/i.test(words)) return null;
  if (COMPARES.test(words)) return `${START} Call compare_series now with both instruments and the user's bar size, else 1d. ${END}`;
  if (BY_CLOCK.test(words)) return `${START} Call time_of_day_profile now, group time_of_day, slots as long as the user's bar size. ${END}`;
  if (DAY_SHAPE.test(words)) return `${START} Call series_stats now with the instrument: it gives the daily range, gaps and up days over all open days. ${END}`;
  return null;
}

const MINUTES = "(\\d{1,3})\\s*-?\\s*(?:m|mins?|minutes?)\\b";
/** The slot length of a study by the clock: "every 5 minutes", or "5 minute returns". Null when the words give none, or two. */
export function slotSaid(words: string): number | null {
  const read = (re: string) => new Set([...words.matchAll(new RegExp(re, "gi"))].map((m) => Number(m[1])).filter((n) => n > 0));
  const every = read(`\\bevery\\s+${MINUTES}`), named = every.size ? every : read(`\\b${MINUTES}[\\s-]*(?:returns?|retruns?|slots?|buckets?)`);
  return named.size === 1 ? [...named][0] : null;
}
