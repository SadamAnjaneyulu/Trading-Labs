/**
 * Turns whatever a model sent for a test into a card's settings. The model only types: what the user plainly said wins
 * over it, a hand edit wins over both, and a blank or impossible setting is named instead of refused. Pure.
 */
import { cryptoSymbol } from "./crypto";
import { barMinutes, DAY_TRADES, fillTemplate } from "./research/idea";
import { theirCosts } from "./theirCosts";
import { bareSize, exitSaid, namedIndices, namedSetup, plainWords, setupsNamed, statedBars, statedParams, statedSettings, TEMPLATES, type Template } from "./research/setups";
import { wholeRule } from "./wholeRule";
import { notTested, numbers, TEXTBOOK, type Card, type CardField, type CardProblem } from "./card";

type Bag = Record<string, unknown>;
export type Drafting = {
  /** The user's own words about this idea, and the rule in a pasted answer when those words give none. */
  words: string; pasted?: string;
  /** The newest message, which is all that may change a card already on the page. */
  latest?: string;
  /** The card being changed. */
  prior?: Card;
  /** Settings the user typed on the card. */
  edited?: string[];
};
export type Drafted = { args: Bag & { params: Bag }; problems: CardProblem[]; edited: string[]; changes: string[] };

const bag = (x: unknown): Bag => (x && typeof x === "object" && !Array.isArray(x) ? { ...(x as Bag) } : {});
const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const STOPS = ["none", "points", "pct"], TARGETS = ["none", "points", "pct", "r"];

type Kind = { label: string; unit?: string } & ({ kind: "number"; min: number; above?: boolean; whole?: boolean; max?: number } | { kind: "choice"; options: [string, string][] } | { kind: "clock" });
const SIDES: [string, string][] = [["both", "Long and short"], ["long", "Long only"], ["short", "Short only"]];
const bars = (label: string, min = 1): Kind => ({ label, unit: "bars", kind: "number", min, whole: true, max: 5000 });
const RULES: Record<Template, { name: string; settings: Record<string, Kind> }> = {
  opening_range_breakout: { name: "Opening range breakout", settings: { range_bars: { ...bars("Opening range"), max: 500 } as Kind, gap_filter: { label: "Gap", kind: "choice", options: [["none", "Any day, either side"], ["with_gap", "Only the side of the opening gap"]] } } },
  gap: { name: "Gap", settings: { gap_pct: { label: "Smallest gap", unit: "%", kind: "number", min: 0 }, mode: { label: "Trade the gap", kind: "choice", options: [["fade", "Fade it"], ["follow", "Follow it"]] } } },
  ma_cross: { name: "Moving average cross", settings: { fast: bars("Fast average"), slow: bars("Slow average", 2) } },
  rsi_reversion: { name: "RSI reversal", settings: { period: bars("RSI length", 2), lower: { label: "Buy below", kind: "number", min: 0, max: 100 }, upper: { label: "Sell above", kind: "number", min: 0, max: 100 }, exit_level: { label: "Exit when RSI is back at", kind: "number", min: 0, max: 100 } } },
  time_slot: { name: "Trade at a clock time", settings: { entry_time: { label: "Entry time", kind: "clock" }, hold_bars: bars("Hold for") } },
  band_fade: { name: "Fade a standard deviation band", settings: { length: bars("Band average", 2), mult: { label: "Standard deviations", kind: "number", min: 0, above: true } } },
};
const TYPE_NAMES: Record<string, string> = { none: "None", points: "Points", pct: "Percent", r: "Times the risk", range: "Other side of the range", mid: "Middle of the band" };

function settingsOf(t: Template): Record<string, Kind> {
  const choose = (label: string, types: string[]): Kind => ({ label, kind: "choice", options: types.map((x) => [x, TYPE_NAMES[x]]) });
  const size = (label: string): Kind => ({ label, kind: "number", min: 0, above: true });
  return {
    ...RULES[t].settings,
    direction: { label: "Side", kind: "choice", options: t === "time_slot" ? SIDES.slice(1) : SIDES },
    stop_type: choose("Stop", t === "opening_range_breakout" ? [...STOPS, "range"] : STOPS), stop_value: size("Stop size"),
    target_type: choose("Target", t === "band_fade" ? [...TARGETS, "mid"] : TARGETS), target_value: size("Target size"),
    ...(t === "time_slot" ? {} : { intraday: { label: "Holding", kind: "choice", options: [["true", "Close the same day"], ["false", "May hold overnight"]] } as Kind }),
  };
}
/** Settings a rule runs without: left out, the engine reads them as off. */
const OPTIONAL = new Set(["gap_filter"]);
const sized = (k: string, p: Bag) => !(/_value$/.test(k) && ["none", "range", "mid"].includes(String(p[k.replace("_value", "_type")] ?? "none")));

/** A setting as the engine wants it, or undefined when it is not one. */
function read(kind: Kind, value: unknown): unknown {
  if (kind.kind === "choice") return kind.options.some(([v]) => v === String(value)) ? (String(value) === "true" ? true : String(value) === "false" ? false : String(value)) : undefined;
  if (kind.kind === "clock") return /^([01]?\d|2[0-3]):[0-5]\d$/.test(text(value)) ? text(value).padStart(5, "0") : undefined;
  if (typeof value !== "number" && !text(value)) return undefined;
  const n = Number(value);
  return typeof value !== "boolean" && Number.isFinite(n) ? n : undefined;
}

const typed = (words: string) => new Set([...words.replace(/(\d),(?=\d)/g, "$1").matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));

export const DATES_SAID = /\b(19|20)\d\d\b|\b\d+\s*(years?|months?|weeks?|days?)\b|\b(last|past|previous|since|till|until|upto|up to)\b|\b(jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)[a-z]*\b|\b(in[\s-]sample|out[\s-]of[\s-]sample|split|dates?|today|yesterday)\b|(?<![:\d])\d{1,2}[/-]\d{1,2}(?![:\d])/i;
const HOLD_BACK = /out[\s-]of[\s-]sample|\boos\b|\bhel[dl]?[\s-]?back|\bhold(?:ing)?[\s-]?(?:back|out)|\bunseen\b|\bfor\s+(?:the\s+)?(?:testing|validation|test)\b/i;
const CALENDAR = /\b(19|20)\d\d\b|\b(jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)[a-z]*\b|(?<![:\d])\d{1,2}[/-]\d{1,2}(?![:\d])/i;
/** The parts of the words that say how many days to hold back, with no calendar date in them. */
const holdBackClauses = (words: string) => words.split(/(?<!\d)\.|\.(?!\d)|[;,\n]+|\band\b/i).filter((c) => HOLD_BACK.test(c) && !CALENDAR.test(c));
/**
 * Whether the words give dates for the test. "Keep the newest 2 years for out of sample" asks for held back days, not
 * an end date: read as one, it cut the test short and then held back the newest 30% of what was left.
 */
export function datesSaid(words: string): boolean {
  const clauses = holdBackClauses(words);
  return DATES_SAID.test(clauses.reduce((w, c) => w.replace(c, " "), words));
}
/** "Keep 2 new years for out of sample": the months the user asked to hold back, or null. */
export function heldBackAsked(words: string): number | null {
  for (const c of holdBackClauses(words).reverse()) {
    const m = /(\d+(?:\.\d+)?)\s*(?:new|newest|latest|recent|last|most\s+recent)?\s*(years?|yrs?|months?)\b/i.exec(c);
    if (m) return Math.round(Number(m[1]) * (/^y/i.test(m[2]) ? 12 : 1));
  }
  return null;
}
const HOLDS_ON = /over[\s-]?night|\bnext\b|\bdays?\b|\bhold\w*|\bcarry|\bswing|\bweek|\bsessions\b/i;
const INTRABAR = /stop[\s_-]first|target[\s_-]first|intrabar/i;

const US_INDEX = /^m?(nq|es|ym)$|^(rty|m2k)$/i;
export const NY_HOURS = "09:30-16:00 America/New_York";
const WHOLE_DAY = /\b(?:globex|over[\s-]?night (?:session|open|range)|full (?:day|session)|24[\s-]?hours?|asian? (?:session|open)|london (?:session|open))\b/i;
const HOURS_SAID = /\b(?:new york|ny|chicago|cash (?:session|open|hours)|regular (?:trading )?hours|rth)\b|\d{1,2}:\d{2}/i;
/** Who chose the session on a card. */
export const sessionFrom = (hours: string, words: string) => (hours ? (HOURS_SAID.test(words) ? "your words" : "filled in") : WHOLE_DAY.test(words) ? "your words" : "filled in");
export const SESSIONS: [string, string][] = [[NY_HOURS, "New York cash hours, 9:30 to 16:00"], ["", "Full overnight session, from 17:00 Chicago"]];

/** The instrument as the desk names it: "Nifty 50" is stored as nse/NIFTY. */
export function instrumentOf(value: string): { market: string; symbol: string } | null {
  const s = value.trim();
  if (!s) return null;
  const [m, ...rest] = s.split("/");
  const name = rest.length ? rest.join("/") : s;
  if (/^(nse[\s/]?)?nifty[\s_-]*(50)?$/i.test(name)) return { market: "nse", symbol: "NIFTY" };
  if (/^(nifty[\s_-]*bank|bank[\s_-]*nifty)$/i.test(name)) return { market: "nse", symbol: "BANKNIFTY" };
  if (/^(bse[\s_-]*)?sensex$/i.test(name)) return { market: "bse", symbol: "SENSEX" };
  if (rest.length) return { market: m.toLowerCase(), symbol: name };
  if (US_INDEX.test(s)) return { market: "cme", symbol: s.toUpperCase() };
  if (/^(btc|eth|sol|xrp|doge)$/i.test(s)) return { market: "coinbase", symbol: `${s.toUpperCase()}-USD` };
  return /usd[tc]?$/i.test(s) && /^(btc|eth|sol|xrp|doge)/i.test(s) ? { market: "coinbase", symbol: cryptoSymbol(s) } : { market: "nse", symbol: s.toUpperCase() };
}

/** Costs, sizes and dates only the user's own words can give. */
function theirSettings(a: Bag, words: string, edited: Set<string>) {
  const numbers = typed(words);
  const given = bag(theirCosts({ execution: bag(a.execution) }, words || " ").execution);
  const all = bag(a.execution), kept: Bag = {};
  for (const [k, v] of Object.entries(all)) {
    if (edited.has(`execution.${k}`)) kept[k] = v;
    else if (k === "intrabar" ? INTRABAR.test(words) : ["contracts", "capital", "point_value"].includes(k) ? numbers.has(Number(v)) && new RegExp({ contracts: "contracts?|lots?|qty|quantity", capital: "capital", point_value: "point[\\s_-]*value|lots?" }[k]!, "i").test(words) : k in given && k !== "days_per_year") kept[k] = v;
  }
  if (Object.keys(kept).length) a.execution = kept;
  else delete a.execution;
  if (!datesSaid(words)) { delete a.start; delete a.end; delete a.is_end; }
}

const sameValue = (a: unknown, b: unknown) => String(a) === String(b);

/** What the newest message may change on a card: only what it speaks of. */
function changedBy(latest: string, next: Bag, prior: Bag): Bag {
  const numbers = typed(latest), out = { ...prior };
  for (const [k, v] of Object.entries(next)) {
    if (sameValue(v, prior[k])) continue;
    const about = /^stop/.test(k) ? /\bstop|\bsl\b/i : /^target/.test(k) ? /target|\btp\b|profit/i : null;
    if (about ? about.test(latest) && (typeof v !== "number" || numbers.has(v)) : typeof v === "number" && numbers.has(v)) out[k] = v;
  }
  return out;
}

const CLOSE_THE_DAY = { label: "Close at the end of the day, no stop or target", edits: { "params.intraday": "true" } };

export function draftRule(sent: unknown, d: Drafting): Drafted {
  const words = plainWords(d.words), latest = plainWords(d.latest ?? ""), all = d.pasted ? `${d.pasted}\n${words}` : words;
  const a = bag(sent), problems: CardProblem[] = [];
  const named = setupsNamed(all), prior = d.prior && !setupsNamed(latest).length ? d.prior : undefined;
  const edited = new Set([...(d.edited ?? []), ...(prior?.edited ?? [])]);

  // The rule: the model's if there is one, else the card being changed, else the one setup the words name.
  let template = TEMPLATES.find((t) => t === a.template);
  if (!template && !text(a.code)) {
    template = prior ? TEMPLATES.find((t) => t === prior.args.template) : named.length === 1 ? named[0] : undefined;
    if (!template && prior && text(prior.args.code)) a.code = prior.args.code;
  }
  // "Remove the range setting" after a breakout ran is about that breakout. A model that answers it with another rule the
  // newest words do not name has misread it, so the card keeps the rule being changed.
  const was = prior ? TEMPLATES.find((t) => t === prior.args.template) : undefined;
  if (was && template && template !== was && !namedSetup(template, latest) && !(d.edited ?? []).includes("template")) template = was;
  if (template) { a.template = template; delete a.code; }
  else delete a.template;
  const same = prior && prior.args.template === template ? prior : undefined;
  if (same) for (const k of ["overnight", "start", "end", "is_end", "hours"]) if (same.args[k] !== undefined && (k === "hours" || !datesSaid(latest))) a[k] = same.args[k];
  if (same) a.execution = { ...bag(a.execution), ...bag(same.args.execution) };

  // Where.
  const wanted = namedIndices(same ? latest : all);
  let on = instrumentOf([text(a.market), text(a.symbol)].filter(Boolean).join("/"));
  if (!text(a.symbol)) on = null;
  if (on && !text(a.market)) on = instrumentOf(text(a.symbol));
  const spoken = on !== null && new RegExp(`(?<![a-z0-9])${on.symbol.replace(/-?USDT?$/i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(latest);
  if (same && !spoken) on = { market: text(same.args.market), symbol: text(same.args.symbol) };
  if (wanted.length && !(d.edited ?? []).includes("instrument") && !wanted.some((w) => w.symbol === on?.symbol)) on = wanted[0];
  if (wanted.length && same) edited.delete("instrument");
  Object.assign(a, { market: on?.market ?? "", symbol: on?.symbol ?? "" });
  if (!on?.symbol) problems.push({ field: "instrument", text: "Which instrument? For example NIFTY, SENSEX or BTC-USD." });

  // Bar size.
  const saidBars = statedBars(same ? latest : all);
  let size = text(a.timeframe);
  if (same) size = text(same.args.timeframe);
  if (saidBars && !(d.edited ?? []).includes("timeframe") && !(size && barMinutes(size) && !same && typed(all).has(parseInt(size, 10)))) { size = saidBars; if (same) edited.delete("timeframe"); }
  const minutes = size ? barMinutes(size) : null;
  a.timeframe = size;
  if (!minutes) problems.push({ field: "timeframe", text: size ? `"${size}" is not a bar size. Use 5m, 15m, 1h or 1d.` : "Which bar size? For example 5m or 15m." });

  theirSettings(a, words, edited);
  let params = bag(a.params);

  if (template) {
    const kinds = settingsOf(template);
    // What is not a setting of this rule, or cannot be read, is dropped and then shown as blank.
    params = Object.fromEntries(Object.entries(params).flatMap(([k, v]) => {
      const value = kinds[k] && read(kinds[k], v);
      return value === undefined ? [] : [[k, value]];
    }));
    if (same) params = changedBy(latest, params, bag(same.args.params));
    const said = statedParams(template, same ? latest : all, minutes ?? 0);
    if (said.error) problems.push({ field: "timeframe", text: said.error });
    for (const [k, v] of Object.entries(said.params)) {
      if (!kinds[k] || (d.edited ?? []).includes(`params.${k}`) || read(kinds[k], v) === undefined) continue;
      params[k] = v;
      if (same) edited.delete(`params.${k}`);
    }
    if (same) for (const k of ["stop", "target"] as const) {
      const n = bareSize(latest, k), type = `${k}_type`, value = `${k}_value`;
      if (n === null) continue;
      if (sized(value, params)) { params[value] = n; edited.delete(`params.${value}`); }
      else problems.push({ field: `params.${type}`, text: `Is the ${k} ${n} points or ${n} percent?`, fix: { label: `${n} points`, edits: { [`params.${type}`]: "points", [`params.${value}`]: String(n) } } });
    }
    // Kept as blank: a value the user cleared must not come back as a default.
    const blank = (d.edited ?? []).filter((k) => k.startsWith("params.") && params[k.slice(7)] === undefined).map((k) => k.slice(7));
    if (template === "rsi_reversion") params = { period: 14, lower: 30, upper: 70, ...params };
    // A day trade held overnight is another rule, and the user's words do not ask for it.
    if (!same && DAY_TRADES.has(template) && said.params.intraday === undefined && !edited.has("params.intraday") && !HOLDS_ON.test(all)) { delete params.intraday; delete a.overnight; }
    params = fillTemplate(template, params, typeof a.overnight === "boolean" ? a.overnight : undefined).params;
    if (template === "time_slot") params.intraday = true;
    for (const k of blank) delete params[k];
    if (a.overnight !== undefined || params.intraday !== undefined) a.overnight = params.intraday !== true;
    problems.push(...ruleProblems(template, params, kinds));
    const closes = ["stop_type", "target_type"].some((k) => (params[k] ?? "none") !== "none");
    if (!closes && !exitSaid(template, all) && !["params.stop_type", "params.target_type", "params.intraday"].some((k) => edited.has(k)))
      problems.push({ field: "params.stop_type", text: "You did not say how a trade closes. Set a stop or a target, or close at the end of the day.", fix: CLOSE_THE_DAY });
    // A value the model picked is not the user's idea. It waits until they take it or type their own.
    const mine = new Set([...typed(all), ...numbers(all.replace(/(\d),(?=\d)/g, "$1")), ...(TEXTBOOK[template] ?? [])]), sentParams = bag(bag(sent).params);
    for (const [k, v] of Object.entries(params)) {
      if (!(k in sentParams) || said.params[k] !== undefined || edited.has(`params.${k}`)) continue;
      const number = typeof v === "number" && v !== 0 && !mine.has(v);
      const side = k === "direction" && v !== "both" && !statedSettings(all).direction;
      if (!number && !side) continue;
      const name = kinds[k].label.toLowerCase();
      problems.push({ field: `params.${k}`, confirm: true, text: `You did not give the ${name}. The agent chose ${String(v)}.`, fix: { label: `Use ${String(v)}`, edits: { [`params.${k}`]: String(v) } } });
    }
    if (size && minutes && !saidBars && !same && !edited.has("timeframe") && !typed(all).has(parseInt(size, 10)) && !/\b(daily|hourly|day bars?)\b/i.test(all))
      problems.push({ field: "timeframe", confirm: true, text: `You did not give the bar size. The agent chose ${size}.`, fix: { label: `Use ${size}`, edits: { timeframe: size } } });
  } else if (!text(a.code)) problems.push({ field: "template", text: "Which rule? Pick one, or describe when a trade opens and closes." });

  // A US index trades almost all day, so where its day starts decides what "the opening" is.
  if (US_INDEX.test(text(a.symbol))) {
    if (edited.has("hours")) a.hours = same ? same.args.hours : a.hours;
    else if (WHOLE_DAY.test(all)) delete a.hours;
    else if (!same && !(HOURS_SAID.test(all) && a.hours)) a.hours = NY_HOURS;
    if (!a.hours) delete a.hours;
  }

  a.params = params;
  if (!Object.keys(params).length && !template && !text(a.code)) delete a.params;
  return { args: { ...a, params }, problems, edited: [...edited], changes: same ? changesFrom(same, a, params, template) : [] };
}

function ruleProblems(t: Template, p: Bag, kinds: Record<string, Kind>): CardProblem[] {
  const out: CardProblem[] = [];
  for (const [k, kind] of Object.entries(kinds)) {
    const field = `params.${k}`, v = p[k];
    if (!sized(k, p) || (OPTIONAL.has(k) && v === undefined)) continue;
    if (v === undefined || (t === "time_slot" && k === "direction" && v === "both")) out.push({ field, text: `${kind.label} is blank.` });
    else if (kind.kind === "number") {
      const n = Number(v);
      if (kind.whole && !Number.isInteger(n)) out.push({ field, text: `${kind.label} must be a whole number.` });
      else if (kind.above ? n <= kind.min : n < kind.min) {
        const zero = k === "target_value" && t === "band_fade";
        out.push({ field, text: zero ? `The target is ${n} ${p.target_type === "points" ? "points" : ""}. Did you mean the middle of the band?`.replace(" .", ".") : `${kind.label} must be ${kind.above ? "above" : "at least"} ${kind.min}.`,
          ...(zero ? { fix: { label: "Use the middle of the band", edits: { "params.target_type": "mid" } } } : {}) });
      } else if (kind.max !== undefined && n > kind.max) out.push({ field, text: `${kind.label} must be at most ${kind.max}.` });
    }
  }
  if (p.target_type === "r" && p.stop_type === "none") out.push({ field: "params.stop_type", text: "A target in times the risk needs a stop." });
  if (t === "ma_cross" && Number(p.fast) >= Number(p.slow)) out.push({ field: "params.fast", text: "The fast average must be shorter than the slow one." });
  if (t === "rsi_reversion" && Number(p.lower) >= Number(p.upper)) out.push({ field: "params.lower", text: "The buy level must be below the sell level." });
  return out;
}

function changesFrom(prior: Card, a: Bag, params: Bag, template?: Template): string[] {
  const out: string[] = [], line = (label: string, was: unknown, now: unknown) => { if (!sameValue(was, now)) out.push(`${label}: ${String(was || "blank")} to ${String(now || "blank")}`); };
  line("Instrument", prior.args.symbol, a.symbol);
  line("Bar size", prior.args.timeframe, a.timeframe);
  const before = bag(prior.args.params);
  if (template) for (const [k, kind] of Object.entries(settingsOf(template))) {
    if (!sized(k, params)) continue;
    const show = (v: unknown) => (kind.kind === "choice" ? kind.options.find(([x]) => x === String(v))?.[1] ?? v : v);
    line(kind.label, show(before[k]), show(params[k]));
  }
  return out;
}

/** The rule a model wrote as code, when the words name a built in rule that holds all of it. Its code was wrong too often. */
export function builtInFor(sent: unknown, d: Drafting): Template | null {
  const a = bag(sent), words = plainWords(d.words), all = d.pasted ? `${d.pasted}\n${words}` : words;
  const [t, more] = setupsNamed(all);
  if (!text(a.code)) return null;
  const whole = wholeRule(all, instrumentOf(text(a.symbol))?.symbol);
  if (whole) return whole;
  if (more || (t !== "band_fade" && t !== "opening_range_breakout")) return null;
  const said = statedParams(t, all, barMinutes(statedBars(all) ?? text(a.timeframe)) ?? 0);
  if (notTested(all, t, said.params).length) return null;
  // A stop and a close at the day's end is a whole way out too.
  return said.params.stop_type && (said.params.target_type || said.params.intraday === true) ? t : null;
}

/** What a model sent, as the card shows it. */
export function draftSent(sent: unknown, d: Drafting): Drafted {
  const t = builtInFor(sent, d);
  return draftRule(t ? { ...bag(sent), code: undefined, template: t, params: {} } : sent, d);
}

/** What the user can change by hand. `costs` are the ones the test would use. */
export function cardFields(args: Bag, costs: Bag = {}): CardField[] {
  const p = bag(args.params), t = TEMPLATES.find((x) => x === args.template);
  const value = (v: unknown) => (v === undefined || v === null ? "" : String(v));
  return [
    { key: "instrument", label: "Instrument", kind: "text", value: args.symbol ? `${args.market}/${args.symbol}` : "" },
    { key: "timeframe", label: "Bar size", kind: "text", value: value(args.timeframe) },
    ...(US_INDEX.test(text(args.symbol)) ? [{ key: "hours", label: "Session", kind: "choice", value: value(args.hours), options: SESSIONS } as CardField] : []),
    ...(args.code ? Object.entries(p).filter(([, v]) => ["number", "string"].includes(typeof v)).map(([k, v]): CardField => ({ key: `params.${k}`, label: k.replaceAll("_", " "), kind: typeof v === "number" ? "number" : "text", value: value(v) }))
      : [{ key: "template", label: "Rule", kind: "choice", value: t ?? "", options: TEMPLATES.map((x) => [x, RULES[x].name]) } as CardField]),
    ...(t ? Object.entries(settingsOf(t)).filter(([k]) => sized(k, p)).map(([k, s]): CardField => ({
      key: `params.${k}`, label: s.unit ? `${s.label}, ${s.unit}` : s.label, kind: s.kind === "clock" ? "text" : s.kind, value: value(p[k]), ...(s.kind === "choice" ? { options: s.options } : {}),
    })) : []),
    ...([["point_value", "Point value"], ["cost_per_contract", "Cost a round trip"], ["fee_pct", "Fee each fill, %"], ["slippage_points", "Slippage, points"]] as const)
      .filter(([k]) => k !== "fee_pct" || costs.fee_pct).map(([k, label]): CardField => ({ key: `execution.${k}`, label, kind: "number", value: value(costs[k]) })),
  ];
}

/** The card's settings with what the user typed. Only settings on the card can be changed. */
export function applyEdits(card: Card, edits: Record<string, string>): { args: Bag; edited: string[] } {
  const args: Bag = { ...card.args, params: bag(card.args.params), execution: bag(card.args.execution) };
  const params = args.params as Bag, execution = args.execution as Bag;
  const edited = new Set(card.edited ?? []);
  for (const [key, raw] of Object.entries(edits)) {
    const field = card.fields?.find((f) => f.key === key);
    if (!field && !card.problems?.some((p) => p.fix && key in p.fix.edits)) throw new Error("That setting is not on this card.");
    const value = raw.trim(), n = value === "" ? NaN : Number(value.replaceAll(",", ""));
    edited.add(key);
    if (key === "instrument") {
      const on = instrumentOf(value);
      Object.assign(args, { market: on?.market ?? "", symbol: on?.symbol ?? "" });
      // The hours and costs of one market are not those of another.
      delete args.hours;
    } else if (key === "timeframe") args.timeframe = value;
    else if (key === "hours") { if (value) args.hours = value; else delete args.hours; }
    else if (key === "template") { args.template = value; delete args.entry; delete args.exit; }
    else if (key.startsWith("params.")) {
      const k = key.slice(7);
      if (field?.kind === "number" && !Number.isFinite(n)) delete params[k];
      else params[k] = field?.kind === "number" ? n : value === "true" ? true : value === "false" ? false : value;
      if (k === "intraday") delete args.overnight;
    } else if (key.startsWith("execution.")) {
      const k = key.slice(10);
      if (Number.isFinite(n)) execution[k] = n;
      else { delete execution[k]; edited.delete(key); }
    }
  }
  return { args, edited: [...edited] };
}
