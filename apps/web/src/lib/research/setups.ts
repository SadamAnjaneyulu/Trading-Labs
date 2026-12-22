/**
 * Named setups carry their own rules. "A 15 minute opening range breakout, stop at the other side of the range, target
 * 2 times the risk" says when a trade opens and closes, so the desk must not ask for it again. Everything here reads
 * the user's own words and never the model's. Pure, unit tested.
 */
export type Template = "opening_range_breakout" | "gap" | "ma_cross" | "rsi_reversion";

const ORB = /opening[- ]range|\bORB\b/i;
const NAMED: Record<Template, (w: string) => boolean> = {
  opening_range_breakout: (w) => ORB.test(w) && /break|\bORB\b/i.test(w) && !/\bfad(e|ing)\b|false break|failed break/i.test(w),
  // A gap trade can follow the gap or fade it, so the word alone is not a rule.
  gap: (w) => /\bgap/i.test(w) && /\bfad(e|ing)\b|\bfill|\bfollow|continuation|gap and go/i.test(w),
  // The template averages are simple ones: an EMA cross is left to the model's own code.
  ma_cross: (w) => /(moving average|\bs?mas?\b|golden|death)[\s\S]{0,30}cross|cross[\s\S]{0,30}(moving average|\bsmas?\b)/i.test(w) && !/\bema|exponential/i.test(w),
  rsi_reversion: (w) => /\brsi\b/i.test(w) && /revers|oversold|overbought/i.test(w),
};
/** These close on their own signal, so no stop or target has to be named. */
const OWN_EXIT = new Set<Template>(["ma_cross", "rsi_reversion"]);

export const namedSetup = (template: Template, words: string) => NAMED[template](words);

const EXIT_WORDS = /\bstop\b|\bsl\b|\btarget\b|\btp\b|\bexit|square[ -]?off|(session|day'?s?) (close|end)|end of (the )?(day|session)|\beod\b|times (the )?risk|\b\d+(\.\d+)?\s*R\b/i;
/** A way out the templates cannot express, so it must not be summed up from their settings. */
const OTHER_EXIT = /trail|break ?even|(exit|close|square)[^.\n]{0,25}(\bafter\b|\bat\s+\d{1,2}[:.]\d\d)/i;
const DAY_END = /(session|day'?s?) (close|end)|end of (the )?(day|session)|\beod\b|square[ -]?off|intraday/i;

/** A message that already holds a whole strategy, apart from perhaps the instrument. */
export const readyToRun = (words: string) =>
  /\d+\s*-?\s*(m|min|mins|minute|minutes|h|hr|hour|d|day)\b|daily/i.test(words) &&
  (Object.keys(NAMED) as Template[]).some((t) => NAMED[t](words) && (OWN_EXIT.has(t) || EXIT_WORDS.test(words)));

/** The length of the opening range in bars, from the minutes the user gave. The last mention wins. */
export function rangeBars(words: string, barMin: number): { bars: number; minutes: number } | { error: string } | null {
  // "15min breakout" names the range too, when nothing says it more plainly and it is not a candle size.
  const loose = () => [...words.matchAll(/(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+break[\s-]?out(?!\s*(?:candle|bar|close|chart))/gi)].at(-1);
  let found: (string | undefined)[] | undefined = [...words.matchAll(/(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+(?:opening[\s-]+range|ORB\b)|(?:opening[\s-]+range|\bORB)\s+(?:of\s+)?(?:the\s+)?(?:first\s+)?(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)\b/gi)].at(-1);
  if (!found && ORB.test(words)) found = loose();
  if (!found) return null;
  const minutes = Number(found[1] ?? found[2]);
  if (!barMin || minutes % barMin !== 0 || minutes < barMin) return { error: `A ${minutes} minute opening range cannot be built from ${barMin} minute bars. Give a bar size that divides it.` };
  return { bars: minutes / barMin, minutes };
}

const ENTRY: Record<Template, (p: Record<string, unknown>) => string> = {
  opening_range_breakout: (p) => `a bar closes outside the first ${p.range_bars} bars' range (first break of the day, ${p.direction === "both" ? "either way" : `${p.direction} only`}), filled at the next open`,
  gap: (p) => `the session opens with a gap of at least ${p.gap_pct}%, traded to ${p.mode === "follow" ? "follow" : "fade"} it`,
  ma_cross: (p) => `the ${p.fast} bar average crosses the ${p.slow} bar average, filled at the next open`,
  rsi_reversion: (p) => `RSI(${p.period}) crosses below ${p.lower} or above ${p.upper}, filled at the next open`,
};

function exitText(template: Template, p: Record<string, unknown>): string {
  const stop = p.stop_type === "range" ? "stop at the other side of the range" : p.stop_type === "points" ? `stop ${p.stop_value} points` : p.stop_type === "pct" ? `stop ${p.stop_value}%` : "";
  const target = p.target_type === "r" ? `target ${p.target_value} times the risk` : p.target_type === "points" ? `target ${p.target_value} points` : p.target_type === "pct" ? `target ${p.target_value}%` : "";
  const own = template === "ma_cross" ? "the opposite cross" : template === "rsi_reversion" ? `RSI back at ${p.exit_level}` : "";
  return [stop, target, own, p.intraday === true ? "closed at the session's end" : ""].filter(Boolean).join(", ");
}

/**
 * The entry and exit of a named setup, for the parts the model left out. Null when the user's words do not carry them:
 * then the rule really is missing and has to be asked for.
 */
export function setupRules(template: Template, params: Record<string, unknown>, words: string): { entry: string; exit: string | null } | null {
  if (!namedSetup(template, words)) return null;
  const set = (k: string) => typeof params[k] === "string" && params[k] !== "none";
  const exitSaid = OWN_EXIT.has(template) || (EXIT_WORDS.test(words) && !OTHER_EXIT.test(words) && (set("stop_type") || set("target_type") || DAY_END.test(words)));
  return { entry: ENTRY[template](params), exit: exitSaid ? exitText(template, params) : null };
}

/** A stop or target given with its size or place. A bare mention ("remove the stop") is not one. */
const GIVEN = {
  stop: /(\bstop([ -]?loss)?|\bsl\b)\s*(is |at |of |= ?|: ?)?(the )?(\d|other|opposite)|\d\s*(%|points?|pts?)?\s*(stop|sl)\b/i,
  target: /(\btarget|take[ -]profit|\btp\b)\s*(is |at |of |= ?|: ?)?(the )?(\d|other|opposite)|times (the )?risk|\d\s*(%|points?|pts?|r)\s*(target|tp)\b/i,
};

/** A stop or target the user gave must be in the settings, or the test would quietly run without it. */
export function droppedExit(params: Record<string, unknown>, words: string): string | null {
  const gone = (["stop", "target"] as const).filter((k) => {
    const removed = new RegExp(`\\b(no|without( a| any)?|remove( the)?|drop( the)?|skip( the)?)\\s+${k}`, "i");
    return GIVEN[k].test(words) && !removed.test(words) && (params[`${k}_type`] ?? "none") === "none";
  });
  return gone.length ? `The user gave a ${gone.join(" and a ")}, and params leaves ${gone.map((k) => `${k}_type`).join(" and ")} out. Set ${gone.length > 1 ? "them" : "it"} and call test_idea again.` : null;
}

const RULE_KEYS = ["direction", "range_bars", "stop_type", "stop_value", "target_type", "target_value", "intraday"];
const plain = (v: unknown) => (typeof v !== "string" ? v : /^(true|false)$/i.test(v) ? v.toLowerCase() === "true" : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);

/**
 * A model often writes a template's settings beside params, or inside execution, where the tool would drop them
 * unread and the test would run without its stop. They are moved to params; a value already there wins.
 */
export function liftParams(args: unknown): unknown {
  const a = (args ?? {}) as Record<string, unknown>;
  if (!a.template) return args;
  const params = { ...(a.params as Record<string, unknown> | undefined) };
  for (const from of [a, (a.execution ?? {}) as Record<string, unknown>])
    for (const k of RULE_KEYS) if (from[k] !== undefined && params[k] === undefined) params[k] = plain(from[k]);
  return { ...a, params };
}

/**
 * Exchange hours written the ways a model writes them, as "09:15-15:30 Asia/Kolkata". Indian markets have one zone, so
 * it may be left off there. What cannot be read is returned as it came, and the check on the tool refuses it.
 */
export function normalHours(hours: string, market: string): string {
  const m = /^\s*(\d{1,2})[:.](\d\d)\s*(?:-|–|—|to)\s*(\d{1,2})[:.](\d\d)\s*[(,]?\s*([A-Za-z_/+-]*)\s*\)?\s*$/i.exec(hours);
  if (!m) return hours;
  const [, h1, m1, h2, m2, zone] = m;
  const india = /^(nse|bse)$/i.test(market);
  const tz = /^ist$/i.test(zone) || (!zone && india) || /^asia\/(kolkata|calcutta)$/i.test(zone) ? "Asia/Kolkata" : /^utc$/i.test(zone) ? "UTC" : zone;
  return tz ? `${h1.padStart(2, "0")}:${m1}-${h2.padStart(2, "0")}:${m2} ${tz}` : hours;
}
