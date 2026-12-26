/**
 * What the desk works out for itself when an idea arrives as an instrument, a bar size and a rule: which stored series
 * to read, how far back to go, and the execution settings nobody gave. Pure, unit tested. The split itself is made by
 * the engine from dates and bar counts alone (engine/checks.py plan_window).
 */
import { baseCostFor, EXCHANGE_FEE_PCT, indiaFee } from "@/lib/baseCosts";
import { cryptoSymbol, isCryptoMarket } from "@/lib/crypto";
import type { SavedExecution, SettingSource } from "./executionSource";
import type { TradePair } from "./lookahead";
import { dayBefore, endInstant } from "./oosLock";

/** The older 70% is for building ideas, the newest 30% is held back. */
export const SPLIT_SHARE = 0.7;
export const TEMPLATE_BARS = 500_000;
export const CODE_BARS = 200_000;
/** The engine builds larger bars from at most this many stored ones (lake.py MAX_RESAMPLE_SOURCE_ROWS). */
const SOURCE_BARS = 3_000_000;
export const INDIA_HOURS = "09:15-15:30 Asia/Kolkata";

const MINUTES: Record<string, number> = { "1m": 1, "3m": 3, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440 };
const DAY = 86_400_000;

/** "15m", "15min", "2h", "1d" in minutes. Null when it is not a bar size inside one session. */
export function barMinutes(text: string): number | null {
  const m = /^(\d+)\s*-?\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]) * ({ m: 1, h: 60, d: 1440 }[m[2][0].toLowerCase()] ?? 0);
  return n >= 1 && n <= 1440 ? n : null;
}

type Asked = { market: string; symbol: string; timeframe: string; resample_minutes?: number; hours?: string };
export type IdeaSeries = { market: string; symbol: string; timeframe: string; resample_minutes?: number; hours?: string };

/** The stored series behind an idea. Bars of any size are built from the largest stored size that fits into them. */
export function resolveSeries(a: Asked, stored: { market: string; symbol: string; timeframe: string }[]): IdeaSeries | { error: string } {
  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  let market = a.market.toLowerCase(), symbol = a.symbol, sizes: string[];
  // A model often writes the market again in front of the symbol: nse/nse/RELIANCE.
  if (symbol.toLowerCase().startsWith(`${market}/`)) symbol = symbol.slice(market.length + 1);
  // Crypto is stored like any series, under Coinbase's name for the pair: btc, BTCUSDT and btc/usd are BTC-USD.
  if (isCryptoMarket(market)) symbol = cryptoSymbol(symbol);
  {
    const named = stored.filter((s) => same(s.symbol, symbol));
    const found = named.filter((s) => same(s.market, market));
    const use = found.length ? found : new Set(named.map((s) => s.market)).size === 1 ? named : [];
    if (!use.length) {
      const near = [...new Set(stored.filter((s) => s.symbol.toLowerCase().includes(symbol.toLowerCase())).map((s) => `${s.market}/${s.symbol}`))].slice(0, 8);
      return { error: `No stored data for ${a.market}/${a.symbol}.${near.length ? ` Close names: ${near.join(", ")}.` : " Look it up with list_market_data."}` };
    }
    ({ market, symbol } = use[0]);
    sizes = use.map((s) => s.timeframe);
  }
  const wanted = a.resample_minutes ?? barMinutes(a.timeframe);
  const base = (timeframe: string, resample?: number) => {
    // Indian series also store pre-open and closing rows, which are not part of the session.
    const hours = a.hours ?? (/^(nse|bse)$/.test(market) && timeframe !== "1d" ? INDIA_HOURS : undefined);
    return { market, symbol, timeframe, ...(resample && resample !== MINUTES[timeframe] ? { resample_minutes: resample } : {}), ...(hours ? { hours } : {}) };
  };
  if (sizes.includes(a.timeframe)) return base(a.timeframe, a.resample_minutes);
  if (!wanted) return { error: `${a.timeframe} is not a bar size this desk can test. Use 1 minute up to 1 day.` };
  const from = sizes.filter((t) => MINUTES[t] && wanted % MINUTES[t] === 0).sort((x, y) => MINUTES[y] - MINUTES[x])[0];
  if (!from) return { error: `${market}/${symbol} has ${sizes.join(", ")} bars, which cannot be built into ${wanted} minute bars.` };
  return base(from, wanted);
}

/** The most bars a test of this series may use: the limit of the test, or what can be built from the stored bars. */
export function barLimit(s: IdeaSeries, limit: number): number {
  return s.resample_minutes ? Math.min(limit, Math.floor((SOURCE_BARS * (MINUTES[s.timeframe] ?? 1)) / s.resample_minutes)) : limit;
}

/** Coinbase's first bars (BTC-USD, 2015). Nothing crypto is stored from before. */
const CRYPTO_SINCE = "2015-07-20";

/** Dates to ask for when the user gave none. Stored series are read whole; crypto history is long, so only the newest
 * stretch one test can use, and the held back days after it. */
export function defaultDates(s: IdeaSeries, maxBars: number, holdFrom: string | null, now = Date.now()): { start?: string; end?: string } {
  if (!isCryptoMarket(s.market)) return {};
  const span = maxBars * (s.resample_minutes ?? MINUTES[s.timeframe] ?? 1) * 60_000;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const since = Date.parse(CRYPTO_SINCE);
  if (!holdFrom) return { start: day(Math.max(since, now - span)) };
  const hold = Date.parse(holdFrom), end = hold + span * (1 - SPLIT_SHARE) + DAY;
  return { start: day(Math.max(since, hold - span * SPLIT_SHARE)), ...(end < now ? { end: day(end) } : {}) };
}

export type GivenExecution = Partial<{
  point_value: number; contracts: number; cost_per_contract: number; slippage_points: number;
  intrabar: "stop_first" | "target_first" | "skip"; capital: number; days_per_year: 252 | 365; fee_pct: number;
}>;
export type FilledExecution = Required<GivenExecution>;

const tidy = (x: number) => Number(x.toPrecision(6));

/**
 * Every setting a test needs, from the best source there is: what the user gave, their saved instrument, a published
 * cost, then a plain default. Capital defaults to the value of the position, so a return is the unlevered move and
 * nobody has to choose an allocation before there is an edge.
 */
export function fillExecution(
  market: string, symbol: string, given: GivenExecution, saved: SavedExecution | null, firstPrice: number, overnight = true,
): { execution: FilledExecution; sources: Record<string, SettingSource> } {
  const published = baseCostFor(symbol);
  const sources: Record<string, SettingSource> = {};
  const pick = <T,>(name: string, options: [T | null | undefined, SettingSource][]): T => {
    const [value, from] = options.find(([v]) => v != null)!;
    sources[name] = from;
    return value as T;
  };
  const GIVEN = "given in the request", SAVED = "saved instrument", BASE = "published base cost";
  const crypto = isCryptoMarket(market);
  const point_value = pick<number>("point_value", [[given.point_value, GIVEN], [saved?.pointValue, SAVED], [published?.pointValue, BASE], [1, "default"]]);
  const contracts = pick<number>("contracts", [[given.contracts, GIVEN], [saved?.contracts, SAVED], [1, "default"]]);
  // A fixed cost from anywhere means the percentage is not needed, and charging both would count it twice.
  const fixed = given.cost_per_contract ?? saved?.costPerContract ?? published?.costPerContract;
  const india = fixed == null ? indiaFee(market, symbol, overnight) : null;
  const known = crypto ? EXCHANGE_FEE_PCT[market] : india?.pct;
  const fee_pct = pick<number>("fee_pct", [[given.fee_pct, GIVEN], [known, crypto ? "published exchange fee" : "published Indian charges"], [0, "default"]]);
  const cost_per_contract = pick<number>("cost_per_contract", [
    [given.cost_per_contract, GIVEN], [saved?.costPerContract, SAVED], [published?.costPerContract, BASE], [0, fee_pct > 0 ? "default" : "no published cost, so before costs"],
  ]);
  const slippage_points = pick<number>("slippage_points", [[given.slippage_points, GIVEN], [saved?.slippagePoints, SAVED], [published?.slippagePoints, BASE], [tidy(firstPrice * 0.0001), "default"]]);
  const intrabar = pick<FilledExecution["intrabar"]>("intrabar", [[given.intrabar, GIVEN], [saved?.intrabar as FilledExecution["intrabar"], SAVED], ["stop_first", "default"]]);
  const capital = pick<number>("capital", [[given.capital, GIVEN], [saved?.capital, SAVED], [tidy(point_value * contracts * firstPrice), "default"]]);
  const days_per_year = pick<252 | 365>("days_per_year", [[given.days_per_year, GIVEN], [crypto ? 365 : 252, "default"]]);
  if (sources.fee_pct === "default") delete sources.fee_pct;
  return { execution: { point_value, contracts, cost_per_contract, slippage_points, intrabar, capital, days_per_year, fee_pct }, sources };
}

/** Extra charges that every honest strategy must feel. One rerun each, on the same bars. */
export function costProbes(ex: FilledExecution, lowestPrice: number): { name: string; execution: Partial<FilledExecution> }[] {
  return [
    { name: "cost", execution: { cost_per_contract: ex.cost_per_contract + 1 } },
    { name: "slippage", execution: { slippage_points: ex.slippage_points + tidy(lowestPrice * 0.0005) } },
    ...(ex.fee_pct > 0 ? [{ name: "fee", execution: { fee_pct: ex.fee_pct + 0.05 } }] : []),
  ];
}

/**
 * AI written code works out its own profit, so it can forget a cost and look better than it is. Raising each cost must
 * lower the total by at least what the trades would pay. Returns what to fix, or null.
 */
export function ignoredCosts(base: TradePair[], probes: Record<string, TradePair[]>, ex: FilledExecution, lowestPrice: number): string | null {
  if (!base.length) return null;
  const total = (t: TradePair[]) => t.reduce((n, [, pnl]) => n + pnl, 0);
  const drop = (name: string) => total(base) - total(probes[name] ?? []);
  const n = base.length * 0.99, mult = ex.point_value * ex.contracts;
  const bad: string[] = [];
  if (probes.cost && drop("cost") < n * ex.contracts) bad.push("ex['cost_per_contract'] * ex['contracts'] once per trade");
  if (probes.slippage && drop("slippage") <= 0) bad.push("ex['slippage_points'] against you on every market fill");
  if (probes.fee && drop("fee") < n * 2 * 0.0005 * lowestPrice * mult) bad.push("ex['fee_pct'] / 100 * fill price * ex['point_value'] * ex['contracts'] on the entry and on the exit");
  return bad.length ? `The code leaves out costs, so its profit would be too high. Subtract ${bad.join("; ")}. No result was kept. Fix the code and call test_idea again.` : null;
}

/** Templates with no exit of their own: without a session close, a trade could stay open until the data ends. */
export const DAY_TRADES = new Set(["opening_range_breakout", "gap", "time_slot", "band_fade"]);

/**
 * A template needs every exit named. An exit the idea does not mention is not there, so it is filled in as none rather
 * than asked for. With nothing said about holding, an opening range or gap trade closes with its session, and a cross or
 * RSI trade is held until its own exit signal. The names of what was filled in come back, so the result can show them.
 */
export function fillTemplate(template: string, given: Record<string, unknown>, overnight?: boolean): { params: Record<string, unknown>; filled: string[] } {
  const plain: Record<string, unknown> = {
    direction: "both", stop_type: "none", target_type: "none",
    ...((given.stop_type ?? "none") === "none" ? { stop_value: 0 } : {}),
    ...((given.target_type ?? "none") === "none" ? { target_value: 0 } : {}),
    intraday: overnight === undefined ? DAY_TRADES.has(template) : !overnight,
  };
  // The textbook Bollinger settings, when the user named no others.
  if (template === "band_fade") Object.assign(plain, { length: 20, mult: 2, target_value: 0 });
  const filled = Object.keys(plain).filter((k) => given[k] === undefined);
  return { params: { ...plain, ...given }, filled };
}

/** The version to run: the code's own PARAMS, changed by the values given. One version only. */
export function oneVersion(declared: Record<string, unknown>, given: Record<string, unknown> = {}): { params: Record<string, unknown> } | { error: string } {
  const extra = Object.keys(given).filter((k) => !(k in declared));
  if (extra.length) return { error: `params has ${extra.join(", ")}, which the code does not declare in PARAMS.` };
  return { params: { ...declared, ...given } };
}

/**
 * A strategy test needs a way in and a way out from the user. Without them the model would have to make up a rule, so
 * nothing runs and it is told what to ask. A study of how a market behaves has neither, and goes to a study tool.
 */
export function missingRules(a: { entry?: string; exit?: string }): string | null {
  const gaps = [...(a.entry?.trim() ? [] : ["when a trade opens"]), ...(a.exit?.trim() ? [] : ["when it closes"])];
  if (!gaps.length) return null;
  return `Nothing ran. This test needs entry and exit in the user's words, and ${gaps.join(" and ")} is missing. If the user said it, call again with it. If not, ask them in one message with lettered options, and do not say which to pick. If they only want to know how the market behaves, use a study tool instead.`;
}

const text = (x: unknown) => (typeof x === "string" ? x : "");

/** The slots of a time study are as long as the bars the user named, when no other length was given. */
export function withSlots(a: Record<string, unknown>): Record<string, unknown> {
  return a.bucket_minutes === undefined ? { ...a, bucket_minutes: a.group === "weekday" ? 5 : (barMinutes(text(a.timeframe)) ?? 5) } : a;
}

/** The settings of the series statistics when only the instrument was given: whole sessions, textbook lags. */
export const STATS_DEFAULTS = { level: "sessions", max_lag: 20, vr_lags: [2, 4, 8, 16] };

/** Bars for a study by time of day: one bar per slot when the slots line up with the session's start, else the stored bars. */
export function studySeries(a: Record<string, unknown>): Asked {
  const market = text(a.market), symbol = text(a.symbol), slot = Number(a.bucket_minutes);
  const hours = text(a.hours) || undefined, asked = text(a.timeframe);
  const opens = /^(\d\d):(\d\d)/.exec(hours ?? (/^(nse|bse)$/i.test(market) ? INDIA_HOURS : "00:00"));
  const lined = slot >= 1 && slot < 1440 && opens !== null && (Number(opens[1]) * 60 + Number(opens[2])) % slot === 0;
  const whole = a.group !== "weekday" && a.resample_minutes === undefined && lined && (barMinutes(asked) ?? 0) < slot;
  return { market, symbol, timeframe: whole ? `${slot}m` : asked || "1m", ...(typeof a.resample_minutes === "number" ? { resample_minutes: a.resample_minutes } : {}), ...(hours ? { hours } : {}) };
}

/**
 * The settings of a time study that follow from the instrument, so the agent neither asks for them nor gets them wrong.
 * Held back days stay closed: with no split of its own, a study stops before them and says so.
 */
export function fillStudy(a: Record<string, unknown>, s: IdeaSeries, lock: string | null, savedZone?: string): { args: Record<string, unknown>; stops?: string } | { error: string } {
  const { resample_minutes: _r, hours: _h, ...rest } = a;
  const tz = text(a.tz) || (isCryptoMarket(s.market) ? "UTC" : (s.hours?.split(" ")[1] ?? savedZone));
  if (!tz) return { error: `The time zone of ${s.market}/${s.symbol} is not on file. Ask the user which one to use.` };
  const args: Record<string, unknown> = { group: "time_of_day", return_kind: "bar", fdr_alpha: 0.05, ...rest, ...s, tz };
  if (!lock || a.is_end) return { args };
  const last = dayBefore(lock), end = endInstant(text(a.end)), start = endInstant(text(a.start));
  if (end !== null && end <= Date.parse(`${last}T00:00:00Z`)) return { args };
  if (start !== null && start >= Date.parse(`${last}T00:00:00Z`)) return { error: `Every day asked for is held back from ${lock} for the final test on ${s.market}/${s.symbol}. Nothing ran. Tell the user, and offer the days before it.` };
  return { args: { ...args, end: last }, stops: `This study stops before ${last}: the days from ${lock} are held back for the final test on ${s.market}/${s.symbol}. Tell the user.` };
}
