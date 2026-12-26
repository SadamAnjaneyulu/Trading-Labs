/**
 * Named setups carry their own rules. "A 15 minute opening range breakout, stop at the other side of the range, target
 * 2 times the risk" says when a trade opens and closes, so the desk must not ask for it again. Everything here reads
 * the user's own words and never the model's. Pure, unit tested.
 */
export type Template = "opening_range_breakout" | "gap" | "ma_cross" | "rsi_reversion" | "time_slot" | "band_fade";

// "Ranege", "rnage" and "rage" are how it gets typed.
const ORB = /opening[\s-]+(?:range|ranege|rangee|rnage|ragne|rage)|\bORB\b|\b\d+\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+(?:range|ranege|rnage)[\s-]+break|\bfirst[\s-]+\d+\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+(?:range|ranege|rnage|candle|bar)\b/i;
/** "In the same direction of the gap", "with the gap", "gap up we look for longs and vice versa": only the gap's side. */
export const WITH_GAP = /\b(?:same|in\s+the)\s+direction\s+(?:of|as)\s+(?:the\s+)?(?:market'?s?\s+)?(?:opening\s+)?gap\b|\b(?:with|follow(?:ing)?)\s+the\s+gap(?:'?s)?\s+(?:direction|side)\b|\bgap[\s-]+up\b[^.\n]{0,60}\b(?:long|buy|calls?)\b[^.\n]{0,80}\b(?:vice[\s-]+versa|gap[\s-]+down\b[^.\n]{0,40}\b(?:short|sell|puts?))/i;
/** "2SD", "2 standard deviations", "Bollinger bands". */
const BAND = /bollinger|\d(\.\d+)?\s*-?\s*(sd\b|std\b|sigma|standard[\s-]+dev)|standard[\s-]+deviation[\s-]+bands?/i;
const FADE = /\bfad(e|ing)\b|revers|revert|opposite|mean[\s-]?revers/i;
const NAMED: Record<Template, (w: string) => boolean> = {
  opening_range_breakout: (w) => ORB.test(w) && /break|\bORB\b/i.test(w) && !/\bfad(e|ing)\b|false break|failed break/i.test(w),
  // A gap trade can follow the gap or fade it, so the word alone is not a rule.
  gap: (w) => /\bgap/i.test(w) && /\bfad(e|ing)\b|\bfill|\bfollow|continuation|gap and go/i.test(w),
  // The template averages are simple ones: an EMA cross is left to the model's own code.
  ma_cross: (w) => /(moving average|\bs?mas?\b|golden|death)[\s\S]{0,30}cross|cross[\s\S]{0,30}(moving average|\bsmas?\b)/i.test(w) && !/\bema|exponential/i.test(w),
  rsi_reversion: (w) => /\brsi\b/i.test(w) && /revers|oversold|overbought/i.test(w),
  band_fade: (w) => BAND.test(w) && FADE.test(w),
  time_slot: (w) => /\b\d{1,2}:\d{2}\b/.test(w) && /\b(buy|sell|long|short)\b/i.test(w) && /\b(exit|close|hold|square)/i.test(w),
};
/** These close on their own signal, so no stop or target has to be named. */
const OWN_EXIT = new Set<Template>(["ma_cross", "rsi_reversion", "time_slot"]);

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
  // "15 minute range" and "15min breakout" name the range too, when nothing says it more plainly and they are not a candle size.
  const loose = () => [...words.matchAll(/(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+(?:range\b|break[\s-]?out(?!\s*(?:candle|bar|close|chart)))/gi)].at(-1);
  let found: (string | undefined)[] | undefined = [...words.matchAll(/(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)[\s-]+(?:opening[\s-]+range|ORB\b)|(?:opening[\s-]+range|\bORB)\s+(?:of\s+)?(?:the\s+)?(?:first\s+)?(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)\b/gi)].at(-1);
  if (!found && ORB.test(words)) found = loose();
  if (!found) return null;
  const minutes = Number(found[1] ?? found[2]);
  if (!barMin || minutes % barMin !== 0 || minutes < barMin) return { error: `A ${minutes} minute opening range cannot be built from ${barMin} minute bars. Give a bar size that divides it.` };
  return { bars: minutes / barMin, minutes };
}

const ENTRY: Record<Template, (p: Record<string, unknown>) => string> = {
  opening_range_breakout: (p) => `a bar closes outside the first ${p.range_bars} bar${p.range_bars === 1 ? "" : "s"}' range (first break of the day, ${p.gap_filter === "with_gap" ? `only on the side of the opening gap${p.direction === "both" ? "" : `, ${p.direction} only`}` : p.direction === "both" ? "either way" : `${p.direction} only`}), filled at the next open`,
  gap: (p) => `the session opens with a gap of at least ${p.gap_pct}%, traded to ${p.mode === "follow" ? "follow" : "fade"} it`,
  ma_cross: (p) => `the ${p.fast} bar average crosses the ${p.slow} bar average, filled at the next open`,
  rsi_reversion: (p) => `RSI(${p.period}) crosses below ${p.lower} or above ${p.upper}, filled at the next open`,
  band_fade: (p) => `fade a touch of the ${p.mult} SD band around the ${p.length} bar average, filled at the band`,
  time_slot: (p) => `${p.direction === "short" ? "sell" : "buy"} at the open of the ${p.entry_time} bar`,
};

function exitText(template: Template, p: Record<string, unknown>): string {
  const stop = p.stop_type === "range" ? "stop at the other side of the range" : p.stop_type === "points" ? `stop ${p.stop_value} points${template === "band_fade" ? " beyond the band" : ""}` : p.stop_type === "pct" ? `stop ${p.stop_value}%` : "";
  const target = p.target_type === "r" ? `target ${p.target_value} times the risk` : p.target_type === "points" ? `target ${p.target_value} points` : p.target_type === "pct" ? `target ${p.target_value}%` : p.target_type === "mid" ? "target the middle of the band" : "";
  const own = template === "ma_cross" ? "the opposite cross" : template === "rsi_reversion" ? `RSI back at ${p.exit_level}` : template === "time_slot" ? `exit after ${p.hold_bars} bar${p.hold_bars === 1 ? "" : "s"}` : "";
  return [stop, target, own, p.intraday === true ? "closed at the session's end" : ""].filter(Boolean).join(", ");
}

/** A template's settings in words. */
export const describeRule = (template: Template, params: Record<string, unknown>) => ({ entry: ENTRY[template](params), exit: exitText(template, params) });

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

type Said<T> = { at: number; value: T };

/** "not long only" and "exit long only at 3pm" do not say the thing. */
const negated = (words: string, at: number) =>
  /\b(no|not|no longer|don'?t|do not|never|instead of|rather than|than|without|exit|close)\s+(be\s+|make it\s+|the\s+)?$/i.test(words.slice(Math.max(0, at - 14), at));

/** The last place the user said a thing. A later message replaces an earlier one. */
function lastSaid<T>(words: string, re: RegExp, read: (m: RegExpMatchArray) => T | null): Said<T> | null {
  let found: Said<T> | null = null;
  for (const m of words.matchAll(re)) {
    if (negated(words, m.index ?? 0)) continue;
    const value = read(m);
    if (value !== null) found = { at: m.index ?? 0, value };
  }
  return found;
}

const DIRECTION = /(?:\b(longs?(?:[\s-]+side)?[\s-]+only|only[\s-]+(?:the[\s-]+)?longs?(?![\s-]*term)|buy[\s-]+side[\s-]+only|only[\s-]+buy[\s-]+side)\b|\b(shorts?(?:[\s-]+side)?[\s-]+only|only[\s-]+(?:the[\s-]+)?shorts?(?![\s-]*term)|sell[\s-]+side[\s-]+only|only[\s-]+sell[\s-]+side)\b|\b(both[\s-]+(?:directions?|sides?|ways)|long[\s-]+(?:and|&)[\s-]+short|either[\s-]+(?:way|side|direction))\b)(?![\s-]*(?:when|if|once|after|while|where|unless|above|below|over|under|term|period|window|moves?|time|frame|sma|ema|ma|average)\b)/gi;
// Both readings of holding in one pattern, so the last one said wins.
const HOLDING = /(\bno[\s-]+overnight|\b(?:don'?t|do not|never)\s+(?:hold|carry)[^.,;\n]{0,15}over[\s-]?night|\bintra[\s-]?day\b(?![\s-]+(?:charges|costs?|chart|data|bars?|candles?|high|low|range|levels?))|(?<=\b(?:(?:day|session)(?:['’]?s)?[\s-]*(?:end|close)|eod|intraday)[\s,:-]{0,3})\bsquare(?:d)?[\s-]*off\b|\bsquare(?:d)?[\s-]*off\b(?=[^.,;\n]{0,30}\b(?:end of (?:the )?(?:day|session)|(?:same|that)[\s-]+day|(?:day|session)(?:['’]s)?[\s-]+(?:end|close)|eod|daily|market[\s-]+close|\d{1,2}:\d{2}|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm))\b)|\b(?:close|closed|exit|exited)\b[^.,;\n]{0,15}\b(?:at|by|on|before)\s+(?:the\s+)?(?:end of (?:the\s+)?(?:day|session)|(?:day|session)(?:['’]s)?[\s-]+(?:end|close))|\beod\b)|(\b(?:swing|positional)\b(?![\s-]+(?:high|low|point|level|structure|pivot|failure|range))|\b(?:hold|held|carry|carried|keep|kept)\b[^.,;\n]{0,20}\b(?:over[\s-]?night|next day|for \d+ (?:days|sessions|weeks))|\bcarry[\s-]*forward\b|\bnrml\b)/gi;

/** The setting in the latest line that names one. A line that says two things, "long when ..., short when ...", sets nothing. */
function settingSaid<T>(words: string, re: RegExp, read: (m: RegExpMatchArray) => T): T | undefined {
  for (const line of words.split("\n").reverse()) {
    const said = new Set<T>();
    for (const m of line.matchAll(re)) if (!negated(line, m.index ?? 0)) said.add(read(m));
    if (said.size) return said.size === 1 ? [...said][0] : undefined;
  }
}

/** Which side to trade and whether a trade may be held overnight, only where the user's words say so plainly. */
export function statedSettings(words: string): { direction?: "long" | "short" | "both"; intraday?: boolean } {
  const direction = settingSaid(words, DIRECTION, (m) => (m[1] ? "long" as const : m[2] ? "short" as const : "both" as const));
  const intraday = settingSaid(words, HOLDING, (m) => Boolean(m[1]));
  return { ...(direction ? { direction } : {}), ...(intraday === undefined ? {} : { intraday }) };
}

type Size = { type: "points" | "pct" | "r" | "range"; value?: number };
const unit = (u: string): Size["type"] => (/^(%|percent)/i.test(u) ? "pct" : /^(points?|pts?)$/i.test(u) ? "points" : "r");
const SIZE = {
  stop: /(?:\bstop(?:[\s-]*loss)?|\bsl\b)\s*(?:is\s|at\s|of\s|to\s|=|:)?\s*(\d+(?:\.\d+)?)\s*(%|percent\b|points?\b|pts?\b)|\b(\d+(?:\.\d+)?)[\s-]*(%|percent|points?|pts?)[\s-]*(?:stop(?:[\s-]*loss)?|sl)\b(?!\s*(?:is|at|of|to|=|:)?\s*\d)|((?:other|opposite) side of (?:the )?(?:first\s+)?(?:\d+\s*-?\s*(?:m|min|mins|minutes?)\s+)?(?:opening )?range|\bstop(?:[\s-]*loss)?\s*(?:is\s|at\s|=|:)?\s*(?:the\s+)?(?:other|opposite) side\b(?!\s+of\b)|\brange[\s-]stop\b|\bstop[^.,;\n]{0,15}\brange (?:low|high)\b)/gi,
  target: /(?:\btarget|\btake[\s-]*profit|\btp\b)\s*(?:is\s|at\s|of\s|to\s|=|:)?\s*(\d+(?:\.\d+)?)\s*(%|percent\b|points?\b|pts?\b|r\b|x\b|times\b)|\b(\d+(?:\.\d+)?)[\s-]*(%|percent|points?|pts?|r)[\s-]*(?:target|tp)\b(?!\s*(?:is|at|of|to|=|:)?\s*\d)|\b(\d+(?:\.\d+)?)\s*(?:x|times)\s+(?:the\s+)?(?:risk|stop)\b|(?:risk[\s:-]*(?:to[\s-]*)?reward|\brr\b)[^\d\n]{0,8}\b1\s*:\s*(\d+(?:\.\d+)?)/gi,
};

function statedSize(words: string, kind: "stop" | "target"): Said<Size> | null {
  const other = kind === "stop" ? /(target|\btp|profit)\s*(is|at|of|=|:)?\s*$/i : /(stop|\bsl|loss)\s*(is|at|of|=|:)?\s*$/i;
  return lastSaid(words, SIZE[kind], (m): Size | null => {
    if (m[1]) return { type: unit(m[2]), value: Number(m[1]) };
    // "target 50 points stop ..." reads as a 50 point stop backwards: the number belongs to the word before it.
    if (m[3]) return other.test(words.slice(Math.max(0, (m.index ?? 0) - 16), m.index)) ? null : { type: unit(m[4]), value: Number(m[3]) };
    if (kind === "stop") return m[5] ? { type: "range" } : null;
    return { type: "r", value: Number(m[5] ?? m[6]) };
  });
}

const SHOWN: Record<Size["type"], (v?: number) => string> = { points: (v) => `${v} points`, pct: (v) => `${v}%`, r: (v) => `${v} times the risk`, range: () => "the other side of the range" };

const MID_TARGET = /(?:\btp\b|\btarget|take[\s-]*profit)\s*(?:is\s+|at\s+|=\s*|:\s*)?(?:the\s+)?(?:mid(?:dle)?\b|mean\b)/gi;

/** Dashes, spaces and bold marks as a person would type them, so a rule copied from a formatted answer reads the same. */
export const plainWords = (words: string) => words.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00a0\u2000-\u200a\u202f]/g, " ").replace(/\*+|`/g, "");

/** The user's latest word on the target is the middle of the band. */
export function wantsMidTarget(words: string): boolean {
  const mid = lastSaid(words, MID_TARGET, () => true), size = statedSize(words, "target");
  return mid !== null && (size === null || mid.at > size.at);
}

/** The stop or target the user gave a size, unless it was taken back or moves during the trade: that has no fixed size. */
function fixedSize(words: string, k: "stop" | "target"): Size | null {
  const size = statedSize(words, k);
  if (!size || (k === "stop" && /trail|break[\s-]?even|\bmove[sd]?\s+(the\s+|my\s+)?(stop|sl)\b|\b(after|once|when)\b[^.\n]{0,40}\b(stop|sl)\b/i.test(words))) return null;
  const removed = lastSaid(words, new RegExp(`\\b(no|without( a| any)?|remove( the)?|drop( the)?|skip( the)?)\\s+${k}`, "gi"), () => true);
  return removed && removed.at > size.at ? null : size.value;
}

const BAND_BARS = /\b(\d+)[\s-]*(?:period|bar|candle)?[\s-]*(?:sma|average)\b|\b(?:sma|average)[\s-]*(\d+)\b|\b(\d+)[\s-]*(?:period|bars)\b/i;

/** The settings of a template that the words plainly give. What they do not say is left out. */
export function statedParams(template: Template, words: string, barMin: number): { params: Record<string, unknown>; error?: string } {
  const params: Record<string, unknown> = {};
  const { direction, intraday } = statedSettings(words);
  if (direction) params.direction = direction;
  if (intraday !== undefined) params.intraday = intraday;
  for (const k of ["stop", "target"] as const) {
    const size = fixedSize(words, k);
    // Only an opening range has another side, and a clock trade has one side.
    if (!size || (size.type === "range" && template !== "opening_range_breakout")) continue;
    Object.assign(params, { [`${k}_type`]: size.type, [`${k}_value`]: size.value ?? 0 });
  }
  let error: string | undefined;
  if (template === "band_fade") {
    if (wantsMidTarget(words)) Object.assign(params, { target_type: "mid", target_value: 0 });
    const mult = /(\d+(?:\.\d+)?)\s*[-x\u00d7]?\s*(?:sd\b|std\b|sigma|standard)/i.exec(words)?.[1];
    const length = BAND_BARS.exec(words)?.slice(1).find(Boolean);
    if (mult) params.mult = Number(mult);
    if (length) params.length = Number(length);
  }
  if (template === "opening_range_breakout" && WITH_GAP.test(words)) params.gap_filter = "with_gap";
  if (template === "opening_range_breakout" && barMin) {
    const range = rangeBars(words, barMin);
    if (range && "error" in range) error = range.error;
    else if (range) params.range_bars = range.bars;
  }
  if (template === "ma_cross") {
    const pair = /\b(\d+)\s*(?:and|&|\/|,|x)\s*(\d+)[\s-]*(?:bar|period|day)?[\s-]*(?:moving[\s-]+averages?|smas?|mas?)\b/i.exec(words)?.slice(1).map(Number);
    if (pair && pair[0] !== pair[1]) Object.assign(params, { fast: Math.min(...pair), slow: Math.max(...pair) });
  }
  if (template === "gap") {
    const size = /\b(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:opening\s+)?gap\b/i.exec(words)?.[1];
    if (size) params.gap_pct = Number(size);
    const fade = /\bfad(?:e|ing)\b/i.test(words), follow = /\bfollow|continuation|gap and go/i.test(words);
    if (fade !== follow) params.mode = fade ? "fade" : "follow";
  }
  if (template === "rsi_reversion") Object.assign(params, { ...rsiLevels(words), ...params });
  if (template === "time_slot" && barMin) Object.assign(params, clockTrade(words, barMin));
  return { params, ...(error ? { error } : {}) };
}

/** "RSI 14, buy below 30, exit at 50". A rule that only buys is long only; "sell above 70" may be an exit or a short, so it sets no side. */
function rsiLevels(words: string): Record<string, unknown> {
  const level = (re: RegExp) => { const n = re.exec(words)?.[1]; return n === undefined ? undefined : Number(n); };
  const period = level(/\brsi\s*[(\s]\s*(\d+)\b(?!\s*(?:m\b|min|%))/i);
  const lower = level(/\b(?:buy|long|enter)\b[^.,;\n]{0,20}\b(?:below|under)\s+(\d+)\b/i), upper = level(/\b(?:sell|short)\b[^.,;\n]{0,20}\b(?:above|over)\s+(\d+)\b/i);
  const exit = level(/\bexit\b(?:\s+(?:when|if|at|rsi|is|back|to|reaches|crosses))*\s+(\d+)\b(?!\s*(?:%|percent|points?|pts?|bars?|days?|min|m\b|:|am\b|pm\b))/i);
  const onlyBuys = lower !== undefined && !/\b(?:sell|short|overbought)\b/i.test(words);
  return Object.fromEntries(Object.entries({ period, lower, upper, exit_level: exit, direction: onlyBuys ? "long" : undefined }).filter(([, v]) => v !== undefined));
}

/** "Buy at 10:00 and exit at 15:00": the entry time, the side and the bars held. Empty unless the words name exactly those two times. */
function clockTrade(words: string, barMin: number): Record<string, unknown> {
  if ((words.match(/\b\d{1,2}:\d{2}\b/g) ?? []).length !== 2) return {};
  const m = /\b(buy|long|sell|short)\b[^.\n]{0,40}?\b(\d{1,2}):(\d{2})\b[^.\n]{0,40}?\b(?:exit|close|sell|cover|square[\s-]?off)\b[^.\n]{0,20}?\b(\d{1,2}):(\d{2})\b/i.exec(words);
  if (!m) return {};
  const from = Number(m[2]) * 60 + Number(m[3]), held = Number(m[4]) * 60 + Number(m[5]) - from;
  if (held <= 0 || held % barMin) return {};
  return { entry_time: `${m[2].padStart(2, "0")}:${m[3]}`, hold_bars: held / barMin, direction: /buy|long/i.test(m[1]) ? "long" : "short" };
}

/** US index futures, by the names they are typed with. "ES" only in capitals, since "es" is a word elsewhere. */
const US_NAMES = [
  { market: "cme", symbol: "NQ", re: /\b(?:[Nn][Qq]|[Nn]asdaq)\b/ },
  { market: "cme", symbol: "ES", re: /\bES\b|\bS&P\b/ },
] as const;

/** The indices in the latest line that names any, in the order they are named. */
export function namedIndices(words: string): { market: string; symbol: string }[] {
  for (const line of words.split("\n").reverse()) {
    const found = [...INDEX_NAMES, ...US_NAMES].map((i) => ({ market: i.market, symbol: i.symbol, at: line.search(i.re) })).filter((i) => i.at >= 0).sort((a, b) => a.at - b.at).map(({ market, symbol }) => ({ market, symbol }));
    if (found.length) return found;
  }
  return [];
}

/** The bar size in the latest words that give one, for example "5m". */
export function statedBars(words: string): string | null {
  const bar = [...words.matchAll(BAR_SAID)].at(-1);
  return bar ? `${bar[1]}${bar[2][0].toLowerCase()}` : null;
}

/** Whether the words say how a trade of this setup closes. */
export const exitSaid = (template: Template, words: string) => OWN_EXIT.has(template) || EXIT_WORDS.test(words);
export const TEMPLATES = Object.keys(NAMED) as Template[];
/** The built in rules these words name. */
export const setupsNamed = (words: string) => TEMPLATES.filter((t) => NAMED[t](words));

/**
 * A setting that says something other than what the user typed. A model that drops "long only" or writes a 3 point stop
 * for 30 would test another rule and report it as theirs.
 */
export function contradicted(params: Record<string, unknown>, words: string): string | null {
  const bad: string[] = [];
  const said = statedSettings(words);
  if ("mult" in params && "length" in params && wantsMidTarget(words) && params.target_type !== "mid")
    bad.push("the user's target is the middle of the band, so set target_type to mid and target_value to 0");
  if (said.direction && params.direction !== said.direction) bad.push(`the user said ${said.direction === "both" ? "both directions" : `${said.direction} only`} and params.direction is ${String(params.direction)}`);
  if (said.intraday !== undefined && params.intraday !== said.intraday) bad.push(said.intraday ? "the user's trade closes with its day, so set overnight to false" : "the user holds overnight, so set overnight to true");
  for (const k of ["stop", "target"] as const) {
    const size = fixedSize(words, k);
    if (!size) continue;
    const { type, value } = size;
    if (params[`${k}_type`] !== type || (value !== undefined && Number(params[`${k}_value`]) !== value))
      bad.push(`the user's ${k} is ${SHOWN[type](value)}, so set ${k}_type to ${type}${value === undefined ? "" : ` and ${k}_value to ${value}`}`);
  }
  return bad.length ? `Nothing ran. These settings are not the user's rule: ${bad.join("; ")}. Fix them and call test_idea again. If you think the user meant something else, ask them.` : null;
}

// "strike" alone is not enough: "strike rate" is how Indian traders say win rate, and price "strikes" a band.
const OPTION_TRADE = /\b(?:straddles?|strangles?|iron[\s-]*(?:condor|fly)|butterfly[\s-]+spread|(?:call|put|credit|debit|calendar|ratio)[\s-]+spreads?|(?:call|put|nifty|banknifty|bank[\s-]nifty|sensex|index|weekly)[\s-]+options?|options?[\s-]+(?:buying|selling|writing|buyer|seller|strategy|premium|chain)|(?:buy|sell|short|write)(?:ing|s)?[\s-]+(?:(?:a|the)[\s-]+)?(?:(?:atm|otm|itm)[\s-]+)?(?:calls?(?![\s-]+auction)|puts?|ce|pe)|\d{4,6}[\s-]*(?:ce|pe|strikes?)|atm|otm|itm|strike[\s-]+(?:price|selection)|(?:nearest|same)[\s-]+strikes?|theta[\s-]+decay)\b/i;
const ON_THE_INDEX = /\b(?:on|just|only|use|test)\b[^.\n]{0,30}\b(?:spot|index|underlying|futures?)\b/i;

/** Whether the latest thing the user asked for is an option trade, and not a later "test it on the index". */
export function optionsAsked(words: string): boolean {
  for (const line of words.split("\n").reverse()) {
    if (OPTION_TRADE.test(line)) return true;
    if (ON_THE_INDEX.test(line)) return false;
  }
  return false;
}

const RULE_KEYS = ["direction", "range_bars", "gap_filter", "stop_type", "stop_value", "target_type", "target_value", "intraday", "length", "mult"];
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

/** "Make the stop 40": a size with no unit, which takes the unit already on the card. */
export function bareSize(words: string, k: "stop" | "target"): number | null {
  if (fixedSize(words, k)?.value !== undefined) return null;
  const name = k === "stop" ? "(?:stop(?:[\\s-]?loss)?|sl)" : "(?:target|tp|take[\\s-]?profit)";
  const m = new RegExp(`\\b${name}\\s*(?:size\\s*)?(?:to|at|of|is|=|:)?\\s*(\\d+(?:\\.\\d+)?)(?![\\d.]|\\s*(?:%|x\\b|r\\b|m\\b|min|bars?\\b|day|:))`, "i").exec(words);
  return m ? Number(m[1]) : null;
}

const CHANGE_WORDS = new Set(("make change set use try the a an my it this same rule now please instead also and to at of on in for with only just stop sl loss target tp take profit " +
  "points point pts percent pct r x times risk long short longs shorts both sides directions side nifty banknifty bank sensex min mins minute minutes m bars bar candles candle " +
  "middle mid mean band intraday run test").split(" "));
/** A short message that only changes settings of a rule already on a card, plain enough to need no model. */
export function onlyChanges(words: string): boolean {
  const w = plainWords(words);
  if (w.length > 120 || !(w.toLowerCase().match(/[a-z]+/g) ?? []).every((x) => CHANGE_WORDS.has(x))) return false;
  const numbers = (w.match(/\d+(\.\d+)?/g) ?? []).length;
  const sizes = (["stop", "target"] as const).filter((k) => typeof (fixedSize(w, k)?.value ?? bareSize(w, k)) === "number").length;
  const known = sizes + (statedBars(w) ? 1 : 0);
  // A number that nothing explains may be the change itself, so the model reads it.
  return numbers === known && (known > 0 || wantsMidTarget(w) || namedIndices(w).length > 0 || Object.keys(statedSettings(w)).length > 0);
}

/** "Yes", "run it", "go ahead": the user agrees to what is on the page. `sure` leaves out "A" and "ok", which may answer something else. */
export const saysRun = (words: string, sure = false) => !(sure && !/\b(yes|yep|yeah|run|test|start|go|proceed|do it)\b/i.test(words)) && /^\s*(?:(?:yes|yep|yeah|ok|okay|sure|please|now|a)[\s,.!)]*)*(?:(?:run|test|start)(?:\s+(?:it|this|them|all|the|test|tests|card|cards|now|anyway|please))*|go(?:\s+ahead)?|proceed|do it)?[\s.!]*$/i.test(words) && /[a-z]/i.test(words);

const ALL_SHARES = /\b(all|every|each)\s+(of\s+)?(the\s+)?(\d{3,4}\s+)?(indian\s+|nse\s+)?(stocks?|shares?)\b|\b\d{3,4}\s+(indian\s+|nse\s+)?(stocks?|shares?)\b/i;
/** "All stocks", "Bulk test on all": says only where to run a rule given earlier. */
const ONLY_ALL = /^\s*(please\s+)?((run|do|test|backtest)\s+(it\s+)?)?((the\s+)?bulk\s+(back[\s-]?)?test(ing)?\s+)?((on|for|across)\s+)?all(\s+of\s+(them|the\s+stocks))?(\s+(indian\s+|nse\s+)?(stocks?|shares?))?(\s+please)?\s*[.!]*\s*$/i;
/**
 * Every word a message may hold and still be started without a model. A short list of allowed words, not of banned
 * ones: another market, a filter, an exit time or anything else not thought of sends the message to the model instead.
 * Words that can narrow the data ("day", "first", "data", "this") are only taken inside the phrases below.
 */
const RULE_WORDS = new Set(("i you we me them s a an the to of in on for across and also is be will with at by " +
  "want wanna mean think have please find edge work test testing backtest run check try " +
  "indian nse stocks stock shares all every each dived divided into sample out " +
  "opening range breakout break orb strategy stratergy rule entry enter exit target stop loss sl opposite oppsite other side outside risk reward times x " +
  "min mins minute minutes m close closes closed candle bar open long short both directions direction intraday end session square off").split(" "));
/**
 * A number, "only" and "sectors" pass only inside a phrase that says what they are. Alone they could be a data window
 * ("test for 5 years") or a narrower universe ("only the IT sector") that happens to reuse the rule's words.
 */
function onlyRuleWords(words: string, minutes: number, candle: number, target: number): boolean {
  const min = "[\\s-]*(?:m|min|mins|minute|minutes)\\b", range = "(?:opening[\\s-]+range|orb|break[\\s-]?out)";
  const phrases = [
    `\\b${minutes}${min}[\\s-]+${range}`, `${range}[\\s-]+(?:of[\\s-]+)?(?:the[\\s-]+)?(?:first[\\s-]+)?${minutes}${min}`, `\\bfirst[\\s-]+${minutes}${min}`,
    `\\b${candle}${min}[\\s-]+(?:candle|bar|close|chart)s?`,
    `\\btarget[\\s:=]*(?:of\\s+|is\\s+|at\\s+)?${target}\\s*(?:x|r|times)\\b`, `\\b${target}\\s*(?:x|r|times)\\s+(?:of\\s+)?(?:the\\s+)?(?:sl|stop|risk)\\b`,
    "\\b\\d{3,4}(?=\\s+(?:indian\\s+|nse\\s+)?(?:stocks?|shares?)\\b)",
    "\\bhave\\s+\\d+\\s*years?\\s+of\\s+data\\b",
    "\\b(?:same|once a|end of(?: the)?)\\s+day\\b", "\\bfirst\\s+(?:break(?:[\\s-]?out)?|close)\\b",
    "\\b(?:into|by)\\s+sectors?\\b", "\\bsector[\\s-]?wise\\b",
    "\\b(?:long|short)[\\s-]+only\\b", "\\bonly[\\s-]+(?:long|short)s?\\b",
  ];
  const left = phrases.reduce((w, p) => w.replace(new RegExp(p, "g"), " "), words.toLowerCase());
  return !/[\d%]/.test(left) && (left.match(/[a-z]+/g) ?? []).every((w) => RULE_WORDS.has(w));
}
const NOT_A_REQUEST = /^\s*(what|why|how|did|does|is|are|was|were|explain|show)\b|\b(do not|don'?t|never)\s+(run|test|backtest)/i;

export type AllStocksCall = {
  market: "nse"; symbol: "ALL"; timeframe: string; template: "opening_range_breakout"; entry: string; exit: string;
  params: { range_bars: number; direction: "long" | "short" | "both"; stop_type: "range"; target_type: "r"; target_value: number; intraday: true };
};

/**
 * The all stocks breakout test, read from the user's own words with no model in between: a small model keeps saying
 * it can only test one stock. Null unless the whole rule is there and nothing else is asked. `said` is oldest first.
 */
export function allStocksCall(said: string[]): AllStocksCall | null {
  const latest = said.at(-1) ?? "";
  const bare = ONLY_ALL.test(latest);
  if (!bare && !(ALL_SHARES.test(latest) && ORB.test(latest))) return null;
  // A bare "all stocks" runs the rule given before it, unless something was said in between: that may change the rule.
  let at = said.length - 1;
  if (bare && !ORB.test(latest)) while (at >= 0 && ONLY_ALL.test(said[at])) at--;
  const words = said[at];
  if (!words || NOT_A_REQUEST.test(words) || !/break|\bORB\b/i.test(words)) return null;
  const stated = statedSettings(words);
  if (stated.intraday === false) return null;
  // The stop must be the range's other side, and no sized stop beside it. "oppsite" is how it gets typed.
  if (!/(\bstop([\s-]*loss)?|\bsl\b)[^.\n]{0,25}\b(opp\w*site|other)\s+(side|end)\b|\b(opp\w*site|other)\s+side\s+of[^.\n]{0,30}\b(stop|sl)\b/i.test(words)) return null;
  const stop = statedSize(words, "stop"), target = statedSize(words, "target");
  if ((stop && stop.value.type !== "range") || target?.value.type !== "r" || !target.value.value) return null;
  // The breakout is judged on 5 minute closes (the user's choice) unless a candle size is named.
  const candle = Number(/(\d+)\s*-?\s*m(?:in(?:ute)?s?)?\s*(?:candle|bar|close|chart|time\s?frame)/i.exec(words)?.[1] ?? 5);
  const range = rangeBars(words, candle);
  // The tool only sees the newest words, and reads "no candle size" as 5 minutes: another size goes to the model.
  if (!range || "error" in range || candle > 60 || range.minutes > 180 || (words !== latest && candle !== 5)) return null;
  if (!onlyRuleWords(words, range.minutes, candle, target.value.value)) return null;
  return {
    market: "nse", symbol: "ALL", timeframe: `${candle}m`, template: "opening_range_breakout",
    // Said here, since after an earlier test the tool no longer sees the message that gave the rule.
    entry: `first ${candle} minute close outside the first ${range.minutes} minutes' range, filled at the next open`,
    exit: `stop at the other side of the range, target ${target.value.value} times the risk, closed the same day`,
    params: { range_bars: range.bars, direction: stated.direction ?? "both", stop_type: "range", target_type: "r", target_value: target.value.value, intraday: true },
  };
}

/** Whether the latest message asks for something to be run on every stock, not merely mentions them. */
export const wantsAllStocks = (words: string) =>
  !NOT_A_REQUEST.test(words) && (ONLY_ALL.test(words) || (ALL_SHARES.test(words) && /\b(test\w*|back[\s-]?test\w*|run|find|check|try)\b/i.test(words)));

/** Indian indices by the names they are typed with. "Bank Nifty" is not also "Nifty". */
const INDEX_NAMES = [
  { market: "nse", symbol: "NIFTY", re: /(?<!bank[\s-]?)\bnifty\b/i },
  { market: "nse", symbol: "BANKNIFTY", re: /\bbank[\s-]?nifty\b/i },
  { market: "bse", symbol: "SENSEX", re: /\bsensex\b/i },
] as const;

/** Every word a band fade request may hold and still be run without a model, as for the all stocks breakout above. */
const BAND_WORDS = new Set(("i you we want wanna mean please can to the of on for in at by and or a an is be it its this that them their there own each all these three " +
  "test testing backtest run check try strategy stratergy rule instruments instuments indices index " +
  "nifty sensex banknifty bank build their sd std standard deviation deviations band bands bollinger when touch touches touched take opposite " +
  "fade reverting revert reversion mean reverse reversal back sl stop loss point points pts from beyond outside tp target mid middle with " +
  "sma period bar bars average min mins minute minutes m timeframe long short both sides directions intraday enter entry exit").split(" "));
/** A short message that only says to go on with what was asked. */
const GO_WORDS = new Set(("a yes y ok okay sure go ahead run it that test was is strategy stratergy i want to all there their the these three 3 instruments instuments " +
  "indices nifty banknifty bank sensex and are you working do please now proceed each on for recommended").split(" "));
const onlyFrom = (words: string, allowed: Set<string>) => (words.toLowerCase().match(/[a-z]+|\d+/g) ?? []).every((w) => allowed.has(w));

export type BandCall = {
  market: "nse" | "bse"; symbol: string; timeframe: string; template: "band_fade"; entry: string; exit: string;
  params: { length: number; mult: number; direction: "long" | "short" | "both"; stop_type: "points"; stop_value: number; target_type: "mid"; target_value: 0; intraday: true };
};
export type BandPlan = { calls: BandCall[]; assumed: string[]; ask?: string };

/**
 * A band fade on Indian indices, read from the user's own words with no model in between: the free models kept
 * writing it as code with the stop on the wrong side. Null unless the whole rule is there and nothing else is asked.
 * `said` is oldest first. With no bar size it asks for one, once.
 */
export function bandPlan(said: string[]): BandPlan | null {
  const at = said.findLastIndex((w) => namedSetup("band_fade", w) && /\d/.test(w) && w.length < 600);
  if (at < 0) return null;
  const rule = said[at], later = said.slice(at + 1);
  if (NOT_A_REQUEST.test(rule)) return null;
  // "5 min", "5m" or "5 minute" may be said in the rule or in a later go ahead.
  const BAR = /\b(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)\b(?:\s*(?:bars?|candles?|timeframe|chart))?/gi;
  // "B" answers the bar size question below.
  const B = /^\s*b\s*[).]?(?=\s|$)/i;
  if (!later.every((w) => onlyFrom(w.replace(BAR, " ").replace(B, " "), GO_WORDS))) return null;
  const mult = Number(/(\d+(?:\.\d+)?)\s*-?\s*(?:sd\b|std\b|sigma|standard)/i.exec(rule)?.[1] ?? 2);
  const length = BAND_BARS.exec(rule);
  const stop = /(?:\bsl\b|\bstop(?:[\s-]*loss)?)\s*(?:is\s+|at\s+|of\s+|=\s*|:\s*)?(\d+(?:\.\d+)?)\s*(?:points?|pts?)\b/i.exec(rule);
  const midTarget = /(?:\btp\b|\btarget|take[\s-]*profit)\s*(?:is\s+|at\s+|=\s*|:\s*)?(?:the\s+)?(?:mid(?:dle)?\b|mean\b|average\b|sma\b)/i.test(rule);
  if (!stop || !midTarget) return null;
  // Numbers count only where a phrase says what they are.
  const left = [BAR, /(\d+(?:\.\d+)?)\s*-?\s*(sd\b|std\b|sigma|standard[\s-]+dev\w*)/gi, /(\d+(?:\.\d+)?)\s*(points?|pts?)\b/gi, length ? new RegExp(length[0], "gi") : /$^/g]
    .reduce((w, re) => w.replace(re, " "), rule);
  if (/\d|%/.test(left) || !onlyFrom(left, BAND_WORDS)) return null;
  const named = INDEX_NAMES.filter((i) => i.re.test(rule));
  if (!named.length) return null;
  const bar = [...[rule, ...later.map((w) => w.replace(B, "15 minute"))].join("\n").matchAll(BAR)].at(-1)?.[1];
  const agreed = later.some((w) => /^\s*(a|y|yes|ok|okay|sure|go|run|proceed)\b/i.test(w));
  const stated = statedSettings(rule);
  if (stated.intraday === false) return null;
  const bars = Number(length?.slice(1).find(Boolean) ?? 20), minutes = Number(bar ?? 5), points = Number(stop[1]);
  if (!(minutes >= 1 && minutes <= 60 && bars >= 2 && bars <= 500 && mult > 0 && points > 0)) return null;
  const assumed = [
    ...(bar ? [] : [`${minutes} minute bars`]),
    ...(length ? [] : [`bands around the ${bars} bar average`]),
    "the order waits at the band, so a touch fills there",
    "the target is the average as it stood at entry",
    ...(stated.intraday === undefined ? ["trades close the same day"] : []),
  ];
  const calls: BandCall[] = named.map((i) => ({
    market: i.market, symbol: i.symbol, timeframe: `${minutes}m`, template: "band_fade",
    entry: `fade a touch of the ${mult} SD band around the ${bars} bar average`,
    exit: `stop ${points} points beyond the band, target the middle of the band, closed the same day`,
    params: { length: bars, mult, direction: stated.direction ?? "both", stop_type: "points", stop_value: points, target_type: "mid", target_value: 0, intraday: true },
  }));
  if (bar || agreed || later.length) return { calls, assumed };
  return {
    calls, assumed,
    ask: `Understood: fade the ${mult} SD bands on ${named.map((i) => i.symbol).join(", ")}, each with its own bands, stop ${points} points beyond the band, target the middle.\n\n` +
      `One thing you did not say: the bar size.\n\nA) 5 minute (recommended)\nB) 15 minute\n\nReply A or B. I will also assume ${assumed.filter((x) => !x.endsWith("minute bars")).join("; ")}. Say if any of that is wrong.`,
  };
}

const BAR_SAID = /\b(\d{1,3})\s*-?\s*(m|min|mins|minutes?|h|hr|hours?)\b(?=[^.,;\n]{0,12}\b(?:bars?|candles?|charts?|time\s?frame)\b)/gi;

/**
 * What the user has already said, for a request that arrives over several messages: a model that guesses early tends
 * to stay with the guess. Only what the words plainly say is listed, and nothing is filled in.
 */
export function ruleSoFar(said: string[]): string | null {
  if (said.length < 2) return null;
  const all = said.join("\n");
  const facts: string[] = [];
  const indices = INDEX_NAMES.filter((i) => i.re.test(all)).map((i) => i.symbol);
  if (indices.length) facts.push(`instruments named: ${indices.join(", ")}`);
  const bar = statedBars(all);
  if (bar) facts.push(`bar size: ${bar}`);
  const { direction, intraday } = statedSettings(all);
  if (direction) facts.push(`direction: ${direction === "both" ? "both" : `${direction} only`}`);
  if (intraday !== undefined) facts.push(intraday ? "closes the same day" : "held overnight");
  for (const k of ["stop", "target"] as const) {
    const size = statedSize(all, k);
    if (size) facts.push(`${k}: ${SHOWN[size.value.type](size.value.value)}`);
  }
  return facts.length ? `The user has said so far (a later message wins): ${facts.join("; ")}.` : null;
}
