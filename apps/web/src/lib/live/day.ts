/**
 * The bars one day table is read from: the index, its near future and the option strikes its 25 delta points can
 * have passed through, all from ICICI's 1 minute history. Server only; the engine does the maths.
 */
import { contracts, listedFutures, market, type Contract } from "./breeze";
import { breezeAt, breezeCandles, SessionBarsError, type BreezeLogin } from "./sessionBars";

/** ICICI allows 100 calls a minute and the live page needs a few of them. */
export const CALL_BUDGET = 90;
const AT_ONCE = 6;
const MINUTE = 60_000;
const DAY_MS = 86_400_000;
const IST = 330 * MINUTE;
const OPEN = 9 * 60 + 15, FIRST_READING = 9 * 60 + 20, SHUT = 15 * 60 + 45;

/** [start minute of the day in India, close, open interest]. */
export type Bar = [number, number, number | null];
export type DayInput = {
  day: string;
  spot: [number, number][];
  future: [number, number][];
  expiries: { expiry: string; contracts: { strike: number; right: "C" | "P"; bars: Bar[] }[] }[];
};
export type DayMeta = { expiries: string[]; future: string; contracts: number; left_out: number };

const istDay = (at: number) => new Date(at + IST).toISOString().slice(0, 10);
const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** One day's candles as bars in time order, keeping trading hours and dropping rows that are not prices. */
export function dayBars(rows: Record<string, unknown>[], day: string): Bar[] {
  const out = new Map<number, Bar>();
  for (const row of rows) {
    const at = breezeAt(row.datetime);
    const close = Number(row.close);
    if (!Number.isFinite(at) || istDay(at) !== day || !(close > 0)) continue;
    const minute = Math.floor(((at + IST) % DAY_MS) / MINUTE);
    const oi = row.open_interest === "" || row.open_interest == null ? NaN : Number(row.open_interest);
    if (minute >= OPEN && minute < SHUT) out.set(minute, [minute, close, oi >= 0 ? oi : null]);
  }
  return [...out.values()].sort((a, b) => a[0] - b[0]);
}

/** The nearest expiry after `day`, and the next one too when the nearest is under 7 days away. */
export function pickExpiries(list: Contract[], day: string): string[] {
  const later = [...new Set(list.map((c) => c.expiry))].filter((d) => d > day).sort();
  return later.length > 1 && daysFrom(day, later[0]) < 7 ? later.slice(0, 2) : later.slice(0, 1);
}

/** The usual gap between listed strikes around `near`. */
export function strikeStep(strikes: number[], near: number): number {
  const sorted = [...new Set(strikes)].filter((k) => Math.abs(k / near - 1) < 0.05).sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((k, i) => k - sorted[i]).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : near * 0.002;
}

/**
 * How many strikes beyond the day's range to read on each side. The 25 delta strike is about 0.67 standard
 * deviations out; the at the money call and put together say how large one is, and 15% is added for the smile.
 */
export function wingStrikes(spot: number, straddle: number | null, years: number, step: number): number {
  const sigma = straddle ? Math.min(0.6, Math.max(0.08, straddle / (0.8 * spot * Math.sqrt(years)))) : 0.2;
  return Math.min(20, Math.max(3, Math.ceil((spot * 0.6745 * sigma * 1.15 * Math.sqrt(years)) / step) + 1));
}

export type Wanted = { expiry: string; strike: number; right: "C" | "P" };

/** Puts from `wing` strikes under the day's low to just over its high, and calls the other way round. */
export function wantedContracts(list: Contract[], expiry: string, low: number, high: number, wing: number, step: number): Wanted[] {
  return list.filter((c) => c.expiry === expiry && (c.right === "P"
    ? c.strike >= low - wing * step && c.strike <= high + 2 * step
    : c.strike >= low - 2 * step && c.strike <= high + wing * step))
    .map((c) => ({ expiry, strike: c.strike, right: c.right }));
}

/** The first `room` contracts, those nearest the day's range first, so a wide day loses only its far wings. */
export function withinBudget(wanted: Wanted[], low: number, high: number, last: number, room: number) {
  const outside = (k: number) => Math.max(low - k, k - high, 0);
  const sorted = [...wanted].sort((a, b) => outside(a.strike) - outside(b.strike) || Math.abs(a.strike - last) - Math.abs(b.strike - last));
  return { asked: sorted.slice(0, Math.max(0, room)), left: Math.max(0, sorted.length - Math.max(0, room)) };
}

/** Today's bars once 9:20 has passed and ICICI has them, else those of the last session that has any. */
export async function dayInput(code: string, login: BreezeLogin, now = Date.now()): Promise<{ input: DayInput; meta: DayMeta }> {
  const exchanges = market(code);
  let calls = 0;
  const candles = async (day: string, extra: Record<string, string>) => {
    calls++;
    const params = new URLSearchParams({
      interval: "1minute", from_date: `${day}T00:00:00.000Z`, to_date: `${day}T23:59:59.000Z`, stock_code: code, ...extra,
    });
    return dayBars(await breezeCandles(params, login), day);
  };

  let day = "", spot: Bar[] = [];
  for (let back = 0; back < 8 && !spot.length; back++) {
    const candidate = istDay(now - back * DAY_MS);
    if (now < Date.parse(`${candidate}T09:20:00+05:30`)) continue;
    if (back && [0, 6].includes(new Date(`${candidate}T00:00:00Z`).getUTCDay())) continue;
    const bars = await candles(candidate, { exch_code: exchanges.cash, product_type: "cash" });
    if (bars.some((b) => b[0] < FIRST_READING)) { day = candidate; spot = bars; }
  }
  if (!day) throw new SessionBarsError("ICICI has no 1 minute index candles for the last week.");

  const list = await contracts(code);
  const expiries = pickExpiries(list, day);
  if (!expiries.length) throw new SessionBarsError(`ICICI lists no option expiry after ${day} for ${code}.`);

  const [future, futureExpiry] = await (async (): Promise<[Bar[], string]> => {
    const expiry = (await listedFutures(code)).find((d) => d >= day);
    if (!expiry) return [[], ""];
    const bars = await candles(day, {
      exch_code: exchanges.options, product_type: "futures", expiry_date: `${expiry}T07:00:00.000Z`,
      right: "others", strike_price: "0",
    });
    return [bars, bars.length ? expiry : ""];
  })();

  const read = new Map<string, Bar[]>();
  const key = (w: Wanted) => `${w.expiry}/${w.right}/${w.strike}`;
  const option = async (w: Wanted) => {
    read.set(key(w), await candles(day, {
      exch_code: exchanges.options, product_type: "options", expiry_date: `${w.expiry}T07:00:00.000Z`,
      right: w.right === "C" ? "call" : "put", strike_price: String(w.strike),
    }));
  };
  const all = async (wanted: Wanted[]) => {
    for (let i = 0; i < wanted.length; i += AT_ONCE) await Promise.all(wanted.slice(i, i + AT_ONCE).map(option));
  };

  const open = spot.filter((b) => b[0] < FIRST_READING).at(-1)![1];
  const low = Math.min(...spot.map((b) => b[1])), high = Math.max(...spot.map((b) => b[1])), last = spot.at(-1)![1];
  const chosen: Wanted[] = [];
  for (const expiry of expiries) {
    const strikes = list.filter((c) => c.expiry === expiry).map((c) => c.strike);
    const step = strikeStep(strikes, open);
    // The call and put at the money are needed anyway, and their prices size the wings.
    const atm = strikes.reduce((best, k) => (Math.abs(k - open) < Math.abs(best - open) ? k : best), strikes[0]);
    const pair: Wanted[] = (["C", "P"] as const).map((right) => ({ expiry, strike: atm, right }));
    await all(pair);
    const at920 = pair.map((w) => read.get(key(w))!.filter((b) => b[0] < FIRST_READING).at(-1)?.[1]);
    const straddle = at920[0] != null && at920[1] != null ? at920[0] + at920[1] : null;
    const years = (Date.parse(`${expiry}T15:30:00+05:30`) - Date.parse(`${day}T09:20:00+05:30`)) / (365 * DAY_MS);
    chosen.push(...wantedContracts(list, expiry, low, high, wingStrikes(open, straddle, years, step), step));
  }

  const rest = withinBudget(chosen.filter((w) => !read.has(key(w))), low, high, last, CALL_BUDGET - calls);
  await all(rest.asked);

  const input: DayInput = {
    day,
    spot: spot.map((b) => [b[0], b[1]]),
    future: future.map((b) => [b[0], b[1]]),
    expiries: expiries.map((expiry) => ({
      expiry,
      contracts: [...read].filter(([k, bars]) => k.startsWith(`${expiry}/`) && bars.length).map(([k, bars]) => {
        const [, right, strike] = k.split("/");
        return { strike: Number(strike), right: right as "C" | "P", bars };
      }),
    })),
  };
  return { input, meta: { expiries, future: futureExpiry, contracts: calls, left_out: rest.left } };
}
