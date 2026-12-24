import "server-only";
import { after } from "next/server";
import { db } from "@/lib/db";
import type { Intraday, Morning, Next15 } from "@/lib/engine";
import { sessionDay } from "@/lib/live/session";
import { type BreezeLogin, dayBars, type SessionBar, SessionBarsError } from "@/lib/live/sessionBars";

export type Shown = { kind: "morning"; data: Morning } | { kind: "during"; data: Intraday } | { kind: "next15"; data: Next15 };

const INSTRUMENT = "nse:NIFTY";
const MINUTE = 60_000;
const DAYS_PER_CALL = 3;          // ICICI history calls made to fill outcomes, one for each day
const GIVE_UP_DAYS = 7;           // after this long, a forecast with no bars is closed with no outcome

/** An India session date and time as epoch milliseconds. */
export const istAt = (day: string, clock: string) => Date.parse(`${day}T${clock}:00+05:30`);

/** The row to keep for a shown forecast. */
export function row(shown: Shown, frozenBefore: string) {
  const { kind, data } = shown;
  const base = {
    kind, instrument: INSTRUMENT, day: data.date, sdPoints: data.sd_points,
    engine: data.made?.engine ?? "", inputs: data.made?.inputs ?? "", frozenBefore, stale: data.stale,
    upChance: null as number | null,
  };
  if (kind === "morning") {
    const { levels, closes, size, gap, vix } = data;
    return { ...base, asAt: "09:15", horizonEnd: "15:30", price: data.open, detail: { levels, closes, size, gap, vix } };
  }
  if (kind === "during") {
    const { levels, closes, label, reading, open } = data;
    return { ...base, asAt: data.as_at, horizonEnd: "15:30", price: data.price, detail: { levels, closes, label, reading, open } };
  }
  const { ranges, up } = data;
  return { ...base, asAt: data.as_at, horizonEnd: data.until, price: data.price, upChance: up.chance, detail: { ranges, up } };
}

/** Saves a forecast if its horizon has not ended. The first save for a moment wins. */
export async function save(userId: string, shown: Shown, frozenBefore: string, now = Date.now()) {
  const r = row(shown, frozenBefore);
  if (r.day !== sessionDay(now, true) || !(now < istAt(r.day, r.horizonEnd))) return;
  if (!Number.isFinite(r.price) || !Number.isFinite(r.sdPoints)) return;
  await db.forecastRecord.createMany({ data: [{ userId, ...r }], skipDuplicates: true });
}

/** Saves after the reply has gone, so the panel is never slowed or broken by it. */
export function keep(userId: string, shown: Shown, frozenBefore: string) {
  const work = () => save(userId, shown, frozenBefore).catch((e) => console.error("forecast record not saved", e instanceof Error ? e.name : e));
  try { after(work); } catch { void work(); }
}

export type Pending = { day: string; asAt: string; horizonEnd: string; price: number; sdPoints: number; upChance: number | null };

/** What happened between the forecast's moment and its horizon, or null when the bars do not reach that far. */
export function outcomeOf(r: Pending, bars: SessionBar[], now: number) {
  const from = istAt(r.day, r.asAt), to = istAt(r.day, r.horizonEnd);
  const inside = bars.filter((b) => b.at >= from && b.at < to);
  const last = inside.at(-1);
  // ICICI can miss a minute or two. While the day is running that may only be a late bar, so wait for it.
  const shut = now > istAt(r.day, "16:00");
  if (!last || !(r.sdPoints > 0) || last.at < to - 3 * MINUTE || (!shut && bars[bars.length - 1].at < to - MINUTE)) return null;
  return {
    dayOpen: bars[0].open,
    outHigh: Math.max(...inside.map((b) => b.high)),
    outLow: Math.min(...inside.map((b) => b.low)),
    outClose: last.close,
    moveSd: (last.close - r.price) / r.sdPoints,
    brier: r.upChance === null ? null : ((last.close > r.price ? 1 : 0) - r.upChance) ** 2,
  };
}

/** Fills outcomes for forecasts whose horizon has ended, newest days first. Returns why some are still waiting. */
export async function settle(userId: string, login: BreezeLogin | undefined, now = Date.now()): Promise<string | null> {
  const pending = await db.forecastRecord.findMany({
    where: { userId, outcomeAt: null }, orderBy: { createdAt: "desc" }, take: 500,
    select: { id: true, day: true, asAt: true, horizonEnd: true, price: true, sdPoints: true, upChance: true },
  });
  const due = pending.filter((r) => now >= istAt(r.day, r.horizonEnd) + MINUTE);
  if (!due.length) return null;
  if (!login) return "Log in to ICICI on the Brokers page to fill in what happened.";
  for (const day of [...new Set(due.map((r) => r.day))].slice(0, DAYS_PER_CALL)) {
    let bars: SessionBar[];
    try {
      bars = await dayBars({ venue: "india", product: "cash", symbol: "NIFTY" }, login, day, now);
    } catch (e) {
      if (e instanceof SessionBarsError) return e.message;
      throw e;
    }
    for (const r of due.filter((x) => x.day === day)) {
      const out = outcomeOf(r, bars, now);
      // A holiday, or a gap at ICICI that has not healed: close it, so it does not hold up the others for ever.
      const lost = now - istAt(r.day, "15:30") > GIVE_UP_DAYS * 86_400_000;
      if (out || lost) await db.forecastRecord.update({ where: { id: r.id }, data: { ...out, outcomeAt: new Date(now) } });
    }
  }
  return null;
}
