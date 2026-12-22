"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { clock, minute, readSession, sessionDay, type Profile, type Venue } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { pct01 } from "@/lib/format";
import { joinBars, tfName } from "@/lib/live/candles";
import { ChartControls, price, PriceChart, useChartChoice } from "./PriceChart";
import { Note } from "../ui";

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
  const choice = useChartChoice("tl-chart-day", 5);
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
    <div className="mt-2 flex flex-wrap gap-2">
      {login && <Link className="btn-primary" href="/app/brokers">Open Brokers</Link>}
      {!stored && (data || login) && <Link className="btn" href="/app/markets/next">Prepare for the next session</Link>}
    </div>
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ChartControls choice={choice}/>
        {ended && <Link className="btn-primary" href="/app/markets/next">Prepare for the next session</Link>}
      </div>
      <PriceChart bars={joinBars(bars, choice.tf)} slots={Math.ceil(LENGTH[venue] / choice.tf)} style={choice.style} range={range}
        label={`${choice.style === "line" ? "Closing prices" : "Candles"} of ${tfName(choice.tf)}, the first fifteen-minute range and the usual range for the rest of the session`}
        axis={slot => clock(bars[0].at + slot * choice.tf * minute, venue)} time={at => `${clock(at, venue)} ${zone[venue]}`}
        levels={!gap && bars.length >= 15 ? [{price: hi, label: "First 15 min high"}, {price: lo, label: "First 15 min low"}] : []}/>
    </div>
    <Note>This is today&apos;s session.{range && past ? ` The shaded box is where the rest of the day mostly stayed on the last ${past.sessions} days, measured from this minute. ${later != null ? `On later days price stayed inside about ${later} times in 10, so it can break out on either side.` : "There are too few days to check how often it held."}` : ended ? "" : " The box for the rest of the day appears when there are enough stored past days."} {!delayed && explanation}</Note>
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
