"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { clock, minute, readSession, sessionDay, type Profile, type Venue } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { pct01 } from "@/lib/format";
import { ticks } from "@/lib/ticks";
import { Note } from "../ui";

const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : n < 10 ? 4 : 2 });
const zone = { india: "IST", crypto: "UTC", us: "ET" };

type Result = { bars: SessionBar[]; source: string };
function useMarketData<T>(url: string, poll: boolean, paused: boolean, day?: string) {
  const [state, set] = useState<{data?: T; error?: string; login?: boolean}>({});
  useEffect(() => {
    if (!url || paused) return;
    if (!poll) set({});
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(poll ? 45_000 : 115_000)])});
        const data = await response.json();
        if (signal.aborted) return;
        if (!response.ok) {
          set({error: data.error || "No data returned.", login: data.login});
          if (response.status < 500) return;
        } else set({data});
      } catch {
        if (!signal.aborted) set({error: "The market data request did not finish."});
      }
      if (poll && !signal.aborted) timer = setTimeout(refresh, minute - Date.now() % minute + 3000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, paused, poll, day]);
  return state;
}

/** Minutes from the first bar to the end of the session. */
const LENGTH = { india: 375, crypto: 1440, us: 390 };

function PricePath({bars, venue, levels, range}: {
  bars: SessionBar[]; venue: Venue; levels: number[]; range: {low: number; high: number} | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const last = bars.at(-1)!, start = bars[0].at;
  const cursor = bars.find(b => b.at === hover) ?? last;
  const bounds = range ? [range.low, range.high] : [];
  const high = Math.max(...bars.map(b => b.high), ...levels, ...bounds), low = Math.min(...bars.map(b => b.low), ...levels, ...bounds);
  const pad = (high - low) * .06 || high * .001 || 1, top = high + pad, bottom = low - pad;
  // The whole session is on the axis, so the empty part shows how much of the day is left.
  const minutes = Math.max(LENGTH[venue], (last.at - start) / minute + 1);
  const x = (at: number) => (at - start) / minute / minutes * 1000;
  const y = (v: number) => 100 * (top - v) / (top - bottom);
  const path = bars.map((b,i) => (i && b.at - bars[i - 1].at === minute ? "L" : "M") + x(b.at).toFixed(2) + "," + y(b.close).toFixed(3)).join("");
  const now = x(last.at);
  const hours = [0,.2,.4,.6,.8,1].map(t => start + Math.round(t * minutes) * minute);
  const tag = "absolute left-0 -translate-y-1/2 whitespace-nowrap";
  return <figure className="min-w-0 space-y-2">
    <figcaption className="num flex flex-wrap gap-x-4 gap-y-1 text-[14.5px] text-dim">
      <span className="font-medium text-text">{clock(cursor.at,venue)} {zone[venue]}</span>
      <span>Open {price(cursor.open)}</span><span>High {price(cursor.high)}</span><span>Low {price(cursor.low)}</span><span>Close {price(cursor.close)}</span>
    </figcaption>
    <div className="flex gap-3">
      <div className="relative h-64 min-w-0 grow sm:h-80">
        <svg className="absolute inset-0 size-full cursor-crosshair" viewBox="0 0 1000 100" preserveAspectRatio="none"
          role="img" aria-label="One-minute closing prices, the first fifteen-minute range and the usual range for the rest of the session"
          onPointerLeave={() => setHover(null)} onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect();
            const target = start + (e.clientX - box.left) / box.width * minutes * minute;
            setHover(bars.reduce((a, b) => Math.abs(b.at - target) < Math.abs(a.at - target) ? b : a).at);
          }}>
          {ticks(bottom, top).map(v => <line key={v} x2="1000" y1={y(v)} y2={y(v)} className="stroke-line" vectorEffect="non-scaling-stroke"/>)}
          {range && now < 1000 && <>
            <rect x={now} width={1000 - now} y={y(range.high)} height={y(range.low) - y(range.high)} className="fill-accent-soft"/>
            {[range.high, range.low].map(v => <line key={v} x1={now} x2="1000" y1={y(v)} y2={y(v)} className="stroke-accent" strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
          </>}
          {levels.map((v,i) => <line key={i} x2={Math.max(now, 40)} y1={y(v)} y2={y(v)} className="stroke-second" strokeWidth="1.5" strokeDasharray="6 4" vectorEffect="non-scaling-stroke"/>)}
          <path d={path} className="stroke-text" fill="none" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
          {hover != null && <line x1={x(cursor.at)} x2={x(cursor.at)} y2="100" className="stroke-mute" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>}
          <line x1={x(cursor.at)} x2={x(cursor.at)} y1={y(cursor.close)} y2={y(cursor.close)} className="stroke-text" strokeWidth="9" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
        </svg>
        {range && now < 720 && ([[range.high, "usual high", "bottom"], [range.low, "usual low", "top"]] as const).map(([v, text, side]) =>
          <span key={text} className={`num pointer-events-none absolute right-2 text-[14.5px] text-accent ${side === "bottom" ? "pt-1" : "-translate-y-full pb-1"}`} style={{top: `${y(v)}%`}}><b className="font-semibold">{price(v)}</b> {text}<span className="max-sm:hidden"> from here</span></span>)}
      </div>
      <div className="num relative w-[5.5rem] flex-none text-[13.5px] text-mute">
        {ticks(bottom, top).filter(v => Math.abs(y(v) - y(last.close)) > 5 && y(v) > 1 && y(v) < 99).map(v => <span key={v} className={tag} style={{top: `${y(v)}%`}}>{price(v)}</span>)}
        <span className={`${tag} rounded-[4px] bg-text px-1.5 py-0.5 font-medium text-panel`} style={{top: `${y(last.close)}%`}}>{price(last.close)}</span>
      </div>
    </div>
    <div className="num flex justify-between pr-[6.25rem] text-[13.5px] text-mute">{hours.map((h,i) => <span key={h} className={i % 5 ? "hidden sm:inline" : ""}>{clock(h,venue)}</span>)}</div>
    {levels.length > 0 && <p className="num flex items-center gap-2 text-[14px] text-dim"><span aria-hidden className="w-6 border-t-2 border-dashed border-second"/>First 15 minutes: {price(levels[0])} to {price(levels[1])}</p>}
  </figure>;
}

const DAY: Record<string, string> = {
  "Trending up": "Trending up so far.", "Trending down": "Trending down so far.", "Range-like": "Range bound so far.",
  Mixed: "No clear direction so far.", Opening: "The first 15 minutes are still running.", "No movement": "The price has not moved.",
  "Missing bars": "Some minutes are missing, so the day cannot be read.",
};

function Facts({title, rows, children}: {title: string; rows: [string, React.ReactNode][]; children?: React.ReactNode}) {
  return <section className="min-w-0"><h3 className="mb-1 text-[18px] font-semibold">{title}</h3>
    <dl>{rows.map(([k,v]) => <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line-soft py-2.5 text-[15px]"><dt className="text-dim">{k}</dt><dd className="num text-right font-semibold">{v}</dd></div>)}</dl>
    {children}
  </section>;
}

export function SessionPanel({venue, query, profile, name, paused}: {
  venue: Venue; query: string; profile: string; name: string; paused: boolean;
}) {
  const stored = venue === "us";
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const {data, error, login} = useMarketData<Result>("/api/live/bars?" + query, !stored, paused);
  const bars = data?.bars ?? [];
  const read = readSession(bars, venue);
  const day = read && sessionDay(read.last.at, venue === "india");
  const history = useMarketData<Profile>(profile && read && !read.gap ? "/api/live/profile?" + profile : "", false, paused, day ?? undefined);
  if (!read) return <section className="space-y-2" aria-label={name}>
    <h2 className="text-[22px] font-semibold">{login ? "Connect ICICI Direct to see today" : data ? "No trading to show yet" : error ? "Today’s prices did not load" : "Reading today’s prices"}</h2>
    <p className="max-w-[70ch] text-[16px] text-dim">{error || (paused ? "Paused." : data ? "No completed one-minute bars in this session." : "This page shows one-minute prices, whether the day is trending or range bound, and how far it usually moves from here.")}</p>
    {login && <Link className="btn-primary mt-2" href="/app/brokers">Open Brokers</Link>}
  </section>;
  const {last, gap, regime, explanation, efficiency, rv, change, hi, lo} = read;
  const close = last.close;
  const ended = venue === "india" && clock(last.at, venue) === "15:29";
  const delayed = !stored && !ended && now - last.at > 180_000;
  const sample = !paused && !gap && !delayed && !ended ? history.data?.points[bars.length] : null;
  const past = history.data;
  const state = stored ? "Stored data" : paused ? "Paused" : ended ? "Market closed" : delayed ? "Late data" : "Live, one-minute prices";
  const range = sample ? {low: close * (1 + sample.low), high: close * (1 + sample.high)} : null;
  // "Usually" is said only when both sides held on at least half of the later days they were checked on.
  const usual = range && sample?.coverage != null && sample.coverage >= .5;
  const later = sample?.coverage != null && past ? Math.round(sample.coverage * 10) : null;
  return <section className="space-y-5" aria-label={name}>
    <div className="num flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <strong className="text-[26px] font-semibold leading-none">{price(close)}</strong>
      {!gap && <span className={`text-[16px] ${change < 0 ? "text-loss" : "text-gain"}`}>{change > 0 ? "+" : ""}{pct01(change,2)} since the open</span>}
      <span className="ml-auto text-[14px] text-mute">{state} from {data?.source}, {sessionDay(last.at, venue === "india")}, complete to {clock(last.at + minute,venue)} {zone[venue]}</span>
    </div>
    <h2 className="max-w-[34ch] text-[24px] font-semibold leading-snug sm:text-[28px]">
      {delayed ? "The prices are late, so the day is not read." : <>{DAY[regime] ?? regime} {usual && `The rest of the day usually stays between ${price(range.low)} and ${price(range.high)}.`}</>}
    </h2>
    <PricePath bars={bars} venue={venue} range={range} levels={!gap && bars.length >= 15 ? [lo,hi] : []}/>
    <Note>The solid line is this session.{range && past ? ` The shaded box is where the rest of the day mostly stayed on the last ${past.sessions} days, measured from this minute. ${later != null ? `On later days price stayed inside about ${later} times in 10, so it can break out on either side.` : "There are too few days to check how often it held."}` : " The box for the rest of the day appears when there are enough stored past days."} {!delayed && explanation}</Note>
    <div className="grid gap-x-10 gap-y-6 border-t border-line pt-5 md:grid-cols-2 xl:grid-cols-3">
      <Facts title="What the day looks like" rows={[
        ["Type of day", delayed ? "Not read" : regime === "Range-like" ? "Range bound" : regime],
        ["Moves that went somewhere", gap || bars.length < 15 ? "—" : pct01(efficiency,0)],
        ["Swings against a usual day", sample && sample.rv50 > 0 ? `${(rv/sample.rv50).toFixed(2)} times` : "—"],
        ["Most it usually rises from here", sample ? `${sample.high > 0 ? "+" : ""}${pct01(sample.high,2)}` : "—"],
        ["Most it usually falls from here", sample ? pct01(sample.low,2) : "—"],
      ]}>{!sample && profile && <p className="hint mt-2">{ended ? "The session has ended." : paused || delayed || gap ? "The past-days comparison is off for now." : history.error || "Reading past sessions."}</p>}</Facts>
      <section className="space-y-3 text-[15.5px] leading-relaxed xl:col-start-3"><h3 className="text-[18px] font-semibold">Before you pick a strategy</h3>
        <p>This describes the last 30 minutes. It has not been tested as a signal, and a quiet morning can still end in a big move.</p>
        <Link href="/app/strategies/new" className="btn-primary">Test an idea on past days</Link>
      </section>
      <section className="space-y-2 text-[15px] text-dim xl:col-start-2 xl:row-start-1"><h3 className="text-[18px] font-semibold text-text">How this is worked out</h3>
        <p><b className="font-semibold text-text">Type of day:</b> net movement divided by total movement over the last 15 to 30 minutes. 20% or less is range bound, 50% or more is trending.</p>
        {past && <p><b className="font-semibold text-text">Usual range:</b> {past.sessions} full days, {past.first} to {past.last}. It takes the 10th percentile of the remaining lows and the 90th of the remaining highs at this minute. Each check uses only earlier days.</p>}
      </section>
    </div>
  </section>;
}
