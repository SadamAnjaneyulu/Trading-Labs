"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { clock, minute, readSession, sessionDay, type Profile, type Venue } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { pct01 } from "@/lib/format";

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

function PricePath({bars, venue, levels}: {bars: SessionBar[]; venue: Venue; levels: number[]}) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const last = bars.at(-1)!;
  const cursor = bars.find(b => b.at === hover) ?? last;
  const high = Math.max(...bars.map(b => b.high), ...levels);
  const low = Math.min(...bars.map(b => b.low), ...levels);
  const x = (at: number) => (at - bars[0].at) / Math.max(minute, last.at - bars[0].at) * 800;
  const y = (v: number) => 173 - 156 * (v - low) / (high - low || 1);
  const path = bars.map((b,i) => (i && b.at - bars[i - 1].at === minute ? "L" : "M") + x(b.at) + "," + y(b.close)).join("");
  const solid = !path.slice(1).includes("M");
  return <figure className="min-w-0 space-y-2">
    <figcaption className="num flex flex-wrap gap-x-3 gap-y-1 text-xs text-dim">
      <span className="text-text">{clock(cursor.at,venue)} {zone[venue]}</span>
      <span>O {price(cursor.open)}</span><span>H {price(cursor.high)}</span><span>L {price(cursor.low)}</span><span>C {price(cursor.close)}</span>
    </figcaption>
    <div className="flex gap-3">
      <svg className="h-48 min-w-0 grow cursor-crosshair overflow-visible" viewBox="0 0 800 190" preserveAspectRatio="none"
        role="img" aria-label="One-minute closing prices and first fifteen-minute range"
        onPointerLeave={() => setHover(null)} onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          const target = bars[0].at + (e.clientX - box.left) / box.width * (last.at - bars[0].at);
          setHover(bars.reduce((a, b) => Math.abs(b.at - target) < Math.abs(a.at - target) ? b : a).at);
        }}>
        <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="#38bdf8" stopOpacity=".18"/><stop offset="1" stopColor="#38bdf8" stopOpacity="0"/></linearGradient></defs>
        {[17,56,95,134,173].map(v => <line key={v} x2="800" y1={v} y2={v} stroke="#292929"/>)}
        {levels.map((v,i) => <line key={i} x2="800" y1={y(v)} y2={y(v)} stroke="#bd9559" strokeDasharray="5 5" vectorEffect="non-scaling-stroke"/>)}
        {solid && <path d={path+" L800,190 L0,190Z"} fill={`url(#${id})`}/>}
        <path d={path} stroke="#65cdfb" fill="none" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
        <line x1={x(cursor.at)} x2={x(cursor.at)} y2="190" stroke="#aaa" strokeDasharray="3 4"/>
        <circle cx={x(cursor.at)} cy={y(cursor.close)} r="3" fill="#a7e3ff"/>
      </svg>
      <div className="num flex flex-col justify-between py-2 text-[11px] text-dim">{[0,.25,.5,.75,1].map(t => <span key={t}>{price(high - (high - low)*t)}</span>)}</div>
    </div>
    <div className="num flex justify-between text-[11px] text-mute"><span>{clock(bars[0].at,venue)}</span>
      {levels.length > 0 && <span className="text-amber-200/80">Opening 15m · {price(levels[0])} – {price(levels[1])}</span>}
      <span>{clock(last.at,venue)}</span></div>
  </figure>;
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
  if (!read) return <div className="border-y border-line py-5 text-sm text-dim">
    {error || (paused ? "Session paused." : data ? "No completed one-minute bars in this session." : "Reading completed one-minute bars…")}
    {login && <> <Link className="underline" href="/app/brokers">Connect ICICI</Link></>}
  </div>;
  const {last, gap, regime, explanation, rv, change, hi, lo} = read;
  const close = last.close;
  const ended = venue === "india" && clock(last.at, venue) === "15:29";
  const delayed = !stored && !ended && now - last.at > 180_000;
  const sample = !paused && !gap && !delayed && !ended ? history.data?.points[bars.length] : null;
  const past = history.data;
  const state = stored ? "Stored" : paused ? "Paused" : ended ? "Closed" : delayed ? "Delayed" : "1 min";
  return <section className="overflow-hidden rounded border border-line bg-panel">
    <header className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-2 border-b border-line px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-3"><h2 className="font-semibold">{name}</h2>
        <strong className="num text-xl font-medium">{price(close)}</strong>
        {!gap && <span className={`num text-sm ${change < 0 ? "text-loss" : "text-gain"}`}>{change > 0 ? "+" : ""}{pct01(change,2)} since open</span>}
      </div>
      <p className="text-xs text-dim">{state} · {data?.source} · {sessionDay(last.at, venue === "india")} · through {clock(last.at + minute,venue)} {zone[venue]}</p>
    </header>
    <div className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 p-4"><PricePath bars={bars} venue={venue} levels={!gap && bars.length >= 15 ? [lo,hi] : []}/></div>
      <aside className="space-y-3 border-t border-line bg-desk p-4 lg:border-t-0 lg:border-l">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs text-dim">Market regime</h3>
          <strong className="font-medium">{delayed ? "Data delayed" : regime}</strong></div>
        <p className="text-[13px] leading-relaxed text-dim">{delayed ? "Waiting for a recent closed bar." : explanation}</p>
        {profile && <div className="space-y-2 border-t border-line pt-3">
          <h3 className="text-xs text-dim">Remaining session · historical range</h3>
          {sample && past ? <>
            <div className="num flex flex-wrap justify-between gap-2 text-base"><span>{price(close*(1+sample.low))}</span><span className="text-mute">—</span><span>{price(close*(1+sample.high))}</span></div>
            <p className="text-xs leading-relaxed text-dim">{sample.rv50 > 0 && <>Realized volatility is {(rv/sample.rv50).toFixed(2)}× the usual level by this time. </>}
              {sample.coverage != null ? `Both bounds held in ${pct01(sample.coverage,1)} of ${past.sessions-20} later sessions.` : "Too few days to check coverage."}</p>
            <details className="text-xs leading-relaxed text-dim"><summary className="cursor-pointer text-text">How to read this range</summary>
              <p className="mt-2">{past.sessions} full days, {past.first} to {past.last}. We apply the 10th percentile of remaining lows and 90th percentile of remaining highs at this minute to the last close. Either side can break. Each coverage check uses only earlier days. Volatility compares the square root of summed squared log returns to the same-minute median.</p>
            </details>
          </> : <p className="hint">{ended ? "The cash session ended." : paused || delayed || gap ? "Range suspended." : history.error || "Checking prior sessions…"}</p>}
        </div>}
        <details className="text-xs leading-relaxed text-dim"><summary className="cursor-pointer">How regime works</summary>
          <p className="mt-2">Net movement divided by total movement over the last 15–30 completed minutes, using log returns. At most 20% is range-like and at least 50% is trending. Use this to group backtests. A regime describes the recent path and can change.</p>
        </details>
      </aside>
    </div>
  </section>;
}
