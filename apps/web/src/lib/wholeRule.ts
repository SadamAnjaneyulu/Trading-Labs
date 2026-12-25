/**
 * Finds a request that is a built in rule and nothing else, with every setting typed out. The desk can put such a
 * rule on a card itself: a model adds nothing but mistakes, and each call uses up a small free allowance. Pure.
 */
import { barMinutes, DAY_TRADES } from "./research/idea";
import { exitSaid, namedIndices, plainWords, rangeBars, setupsNamed, statedBars, statedParams, type Template } from "./research/setups";

/** The settings that make a rule complete. A stop or target is checked apart. */
const NEEDS: Record<Template, string[]> = {
  opening_range_breakout: ["range_bars"], gap: ["gap_pct", "mode"], ma_cross: ["fast", "slow"], rsi_reversion: ["lower", "exit_level", "direction"], time_slot: ["entry_time", "hold_bars", "direction"], band_fade: ["mult"],
};

/**
 * Every word a request may hold. A list of allowed words and not of banned ones, so a filter, a date, a cost or
 * anything else not thought of sends the message to a model. Words that could narrow a rule are not here.
 */
const ANY = ("i you we me my want wanna to please can could the a an of on in for at by with and or is be it this that test testing backtest back run check try find strategy stratergy rule idea " +
  "bar bars candle candles min mins minute minutes m chart timeframe long short both sides directions side direction only stop loss sl target tp take profit point points pts percent pct r x times risk " +
  "exit close day session end same intraday").split(" ");
const OWN: Record<Template, string> = {
  opening_range_breakout: "opening range breakout break out orb other opposite",
  gap: "gap fade fading follow",
  ma_cross: "moving average averages ma sma smas mas simple cross crossover",
  rsi_reversion: "rsi mean reversion reversal period buy enter below under",
  time_slot: "buy sell every daily",
  band_fade: "sd std standard deviation deviations band bands bollinger fade fading touch reversal reversion period sma average middle mid from",
};

/** The one built in rule these words hold whole, or null. `symbol` is an instrument a model already read from them. */
export function wholeRule(text: string, symbol = ""): Template | null {
  const words = plainWords(text), named = setupsNamed(words);
  if (named.length !== 1) return null;
  const [t] = named, on = namedIndices(words);
  const base = symbol.replace(/USD[TC]$/i, "").toLowerCase();
  const allowed = new Set([...ANY, ...OWN[t].split(" "), "nifty", "banknifty", "bank", "sensex", ...(on.some((o) => o.market === "cme") ? ["nq", "nasdaq", "es"] : []), ...(base ? [base, symbol.toLowerCase(), "bitcoin", "ethereum"] : [])]);
  if (!on.length && !(base && words.toLowerCase().includes(base))) return null;
  if (!(words.toLowerCase().match(/[a-z]+/g) ?? []).every((w) => allowed.has(w))) return null;
  const size = statedBars(words), minutes = size ? barMinutes(size) : null;
  if (!minutes) return null;
  const { params, error } = statedParams(t, words, minutes);
  if (error || !NEEDS[t].every((k) => params[k] !== undefined) || !exitSaid(t, words)) return null;
  // A side or a close that was named but not read would be left off the card too.
  if (/\b(long|short|buy|sell)\b/i.test(words) && params.direction === undefined) return null;
  if (!DAY_TRADES.has(t) && /\b(close|session|end|day|intraday)\b/i.test(words) && params.intraday === undefined) return null;
  // Each number must be one of the settings, so nothing typed is left off the card without a word.
  const range = rangeBars(words, minutes);
  const known = new Set<number>([minutes, parseInt(size!, 10), ...(range && "minutes" in range ? [range.minutes] : []), ...Object.entries(params).flatMap(([k, v]) => (typeof v === "number" && !/_bars$/.test(k) ? [v] : []))]);
  const numbers = (words.replace(/\b\d{1,2}:\d{2}\b/g, (m) => (t === "time_slot" ? " " : m)).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!numbers.every((n) => known.has(n))) return null;
  // A stop or target that was named must have been read.
  const lost = (k: "stop" | "target", re: RegExp) => re.test(words) && params[`${k}_type`] === undefined;
  return lost("stop", /\b(stop|sl)\b/i) || lost("target", /\b(target|tp|profit)\b/i) ? null : t;
}
