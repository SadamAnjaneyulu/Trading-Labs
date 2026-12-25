"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { pct01 } from "@/lib/format";
import { useIndexTick } from "@/lib/live/indexTick";
import { buildModel, GRID, place, toSessions, type Venue } from "@/lib/live/intraday";
import { sessionInput } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { ErrorNote } from "../ui";

const MINUTE = 60_000;

const price = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: v >= 1000 ? 0 : v >= 1 ? 2 : 5 });
const date = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

type Read = { bars?: SessionBar[]; error?: string; login?: boolean };

/** Reads bars from `url`, then again every `every` milliseconds. A failed read keeps the last bars and says so. */
function useBars(url: string, every: number, paused: boolean): Read {
  const [state, set] = useState<Read & { url: string }>({ url: "" });
  useEffect(() => {
    if (!url || paused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let again = every;
      try {
        const res = await fetch(url, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]) });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (res.ok && Array.isArray(body?.bars)) set({ url, bars: body.bars });
        else {
          set((old) => ({ url, bars: old.url === url ? old.bars : undefined, error: body?.error ?? "No prices came back.", login: body?.login }));
          if (res.status < 500) again = 0;
        }
      } catch {
        if (!controller.signal.aborted) set((old) => ({ url, bars: old.url === url ? old.bars : undefined, error: "The price request did not finish." }));
      }
      if (again && !controller.signal.aborted) timer = setTimeout(read, again);
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, every, paused]);
  return state.url === url ? state : {};
}

/** Draws again every `every` milliseconds, so the clock moves on even when no price arrives. */
function useNow(every: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** GARCH(1,1) on daily closes: the variance of the next day after the last close. Asked once for each set of closes. */
function useGarch(closes: number[], daysPerYear: number) {
  const [state, set] = useState<{ key: string; variance?: number; error?: string }>({ key: "" });
  const key = closes.length ? `${daysPerYear}/${closes.length}/${closes[closes.length - 1]}/${closes[0]}` : "";
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const last = closes[closes.length - 1], now = Date.now();
    fetch("/api/live/forecast", {
      method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({
        closes: closes.slice(-1500), days_per_year: daysPerYear, now: new Date(now).toISOString(),
        // The engine also prices an expiry. Only its GARCH fit is used here.
        expiry: new Date(now + 7 * 86_400_000).toISOString(), forward: last, rate: 0, strikes: [last],
      }),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        set(res.ok && body?.garch?.next_var > 0 ? { key, variance: body.garch.next_var } : { key, error: body?.error ?? "GARCH did not run." });
      })
      .catch(() => { if (!controller.signal.aborted) set({ key, error: "GARCH did not run." }); });
    return () => controller.abort();
    // The closes are read through `key`, which changes when they do.
  }, [key, daysPerYear]);
  return state.key === key ? state : { key };
}

/** Everything the two readings share: live bars, the day's size from GARCH and where the price is now. */
function useSession(where: Venue, symbol: string, paused: boolean) {
  const india = where === "india";
  const query = sessionInput(where, "options", symbol).query;
  const tf = GRID[where].step;
  const history = useBars(`/api/live/history?${query}&tf=${tf}`, 10 * MINUTE, paused);
  const recent = useBars(india ? `/api/live/bars?${query}` : `/api/live/history?${query}&tf=${tf}&tail=1`, india ? 30_000 : 3_000, paused);
  const daily = useBars(`/api/live/history?${query}&tf=1440`, 30 * MINUTE, paused);
  const tick = useIndexTick(india ? symbol : "");
  const now = useNow(15_000);

  const sessions = useMemo(() => {
    if (!history.bars) return [];
    const fresh = recent.bars ?? [];
    // India's newest bars are one minute bars, so they replace whole days. Crypto's replace single bars.
    const days = new Set(fresh.map((b) => place(b.at, where).day)), times = new Set(fresh.map((b) => b.at));
    const kept = history.bars.filter((b) => (india ? !days.has(place(b.at, where).day) : !times.has(b.at)));
    return toSessions([...kept, ...fresh], where);
  }, [history.bars, recent.bars, where, india]);

  const today = place(now, where).day, last = sessions[sessions.length - 1];
  const { step, slots, start, offset } = GRID[where];
  const minutes = (((now / MINUTE + offset) % 1440) + 1440) % 1440;
  const weekend = [0, 6].includes(new Date(`${today}T00:00:00Z`).getUTCDay());
  const open = !india || (!weekend && minutes >= start && minutes < start + step * slots);
  const live = !!last && open && last.day === today;
  const elapsed = live ? Math.min(Math.max((minutes - start) / step, 0), slots) : 0;
  const done = Math.floor(elapsed), part = elapsed - done;

  // Days the model may learn from, and the closes GARCH is fitted on: nothing from the day being sized.
  const past = useMemo(() => (live ? sessions.filter((s) => s.day !== today) : sessions), [sessions, live, today]);
  const model = useMemo(() => buildModel(past, where), [past, where]);
  const closes = useMemo(() => {
    if (!daily.bars || !last) return [];
    const by = new Map(daily.bars.map((b) => [place(b.at, where).day, b.close]));
    // ICICI's daily bar can lag, so a finished session it does not have yet is closed from its own bars.
    const newest = [...by.keys()].sort().at(-1) ?? "";
    for (const s of sessions) if (s.day > newest && s.count >= GRID[where].full) by.set(s.day, s.close);
    return [...by].filter(([day]) => (live ? day < today : day <= last.day)).sort(([a], [b]) => a.localeCompare(b));
  }, [daily.bars, sessions, where, live, today, last]);
  const values = useMemo(() => closes.map(([, v]) => v), [closes]);
  const garch = useGarch(values.length >= 251 ? values : [], india ? 252 : 365);

  const lastBar = recent.bars?.[recent.bars.length - 1] ?? history.bars?.[history.bars.length - 1];
  const ticked = live && tick && now - tick.at < MINUTE && tick.at > (lastBar?.at ?? 0) ? tick.price : null;
  const spot = ticked ?? last?.close ?? null;
  // A one minute India bar is stamped at its start, so more than three minutes behind the clock means prices stopped.
  const behind = live && india && !ticked && !!lastBar && now - lastBar.at > 4 * MINUTE;
  const day = model && garch.variance ? garch.variance * model.inside : null;

  const login = history.login || recent.login || daily.login;
  const failed = history.error ?? recent.error ?? daily.error ?? garch.error;
  const waiting = !history.bars ? "Reading past bars…" : !model ? "Fewer than 10 full past sessions came back, which is too few to size the session from."
    : !daily.bars ? "Reading daily closes…" : values.length < 251 ? "GARCH needs at least 251 daily closes and fewer came back."
      : !day ? "Running GARCH…" : null;
  return {
    login, failed, waiting, model, day, spot, live, done, part, last, behind, lastBar, closes, now,
    noBarsToday: india && open && !!last && last.day !== today,
  };
}

type State = ReturnType<typeof useSession>;

function Problem({ state, label }: { state: State; label: string }) {
  if (state.login) return <section className="panel space-y-2" aria-label={label}><h3 className="font-semibold">{label}</h3><p className="hint">This needs today’s ICICI login, open or shut. <Link className="underline" href="/app/brokers">Open Brokers</Link></p></section>;
  if (state.failed && state.waiting) return <ErrorNote>{state.failed}</ErrorNote>;
  return <p className="panel hint" role="status">{state.waiting}</p>;
}

/** How big a usual session is by GARCH. Stands in on the GARCH tab while there are no option quotes. */
export function DaySize({ where, symbol, paused }: { where: Venue; symbol: string; paused: boolean }) {
  const state = useSession(where, symbol, paused);
  const { day, spot, live, last } = state;
  if (state.waiting || day == null || spot == null || !last) return <Problem state={state} label="Usual move by GARCH" />;
  const size = Math.sqrt(day);
  return (
    <section className="panel space-y-2" aria-label="Usual move by GARCH">
      <h3 className="text-heading font-semibold leading-snug">
        GARCH sizes {live ? "today" : "the next session"} at a usual move of ±{pct01(size, 2)}, about ±{price(spot * size)} points{where === "india" ? " from the open" : ""}.
      </h3>
      <p className="hint">From daily closes up to {date(state.closes[state.closes.length - 1][0])}. About 2 days in 3 should end inside it. It says how big, not which way, and has not been checked in this form.</p>
    </section>
  );
}
