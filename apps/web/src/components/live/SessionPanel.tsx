"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { clock, minute, readSession, sessionDay, type Profile, type Venue } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { pct01 } from "@/lib/format";
import { group, offsetMs, tfName, withPrice, ZONES } from "@/lib/live/candles";
import type { Quote } from "@/lib/live/types";
import { ChartControls, price, PriceChart, useChartChoice } from "./PriceChart";
import { Note } from "../ui";

type Result = { bars: SessionBar[]; source: string };
/** Reads `url` once, then again every `every` milliseconds (on the minute when a minute or more). */
function useMarketData<T>(url: string, every: number, paused: boolean, day?: string) {
  const [state, set] = useState<{data?: T; error?: string; login?: boolean}>({});
  useEffect(() => {
    if (!url || paused) return;
    if (!every) set({});
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(every ? 45_000 : 115_000)])});
        const data = await response.json();
        if (signal.aborted) return;
        if (!response.ok) {
          set((old) => ({data: every ? old.data : undefined, error: data.error || "No data returned.", login: data.login}));
          if (response.status < 500) return;
        } else set({data});
      } catch {
        if (!signal.aborted) set((old) => ({data: every ? old.data : undefined, error: "The market data request did not finish."}));
      }
      if (every && !signal.aborted) timer = setTimeout(refresh, every < minute ? every : every - Date.now() % minute + 3000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, paused, every, day]);
  return state;
}

type ShareQuote = Quote & { at: number };
/** The live price and book of one NSE share, pushed by the server as ICICI sends them. */
function useShare(code: string, paused: boolean) {
  const [state, set] = useState<{quote?: ShareQuote; error?: string}>({});
  useEffect(() => {
    set({});
    if (!code || paused || typeof EventSource === "undefined") return;
    const source = new EventSource("/api/live/quote?" + new URLSearchParams({code}));
    source.addEventListener("quote", (e) => set({quote: JSON.parse((e as MessageEvent).data)}));
    source.addEventListener("problem", (e) => { set({error: JSON.parse((e as MessageEvent).data).error}); source.close(); });
    return () => source.close();
  }, [code, paused]);
  return state;
}

const count = (n?: number) => (n == null ? "—" : n.toLocaleString("en-IN"));

function Book({quote, error}: {quote?: ShareQuote; error?: string}) {
  const depth = quote?.depth ?? [];
  const bid = depth.reduce((sum, level) => sum + level[1], 0), ask = depth.reduce((sum, level) => sum + level[3], 0);
  return <section className="space-y-2 border-t border-line pt-5" aria-label="Order book">
    <h3 className="text-[18px] font-semibold">Order book, five best prices each side</h3>
    {!depth.length ? <p className="hint">{error || "Waiting for ICICI to send the book. It arrives while the market is open."}</p> : <>
      <div className="max-w-[560px] overflow-x-auto"><table className="num w-full text-right text-[15px]">
        <thead><tr className="text-mute"><th className="py-1 font-medium">Buyers want</th><th className="font-medium">Bid</th><th className="font-medium">Ask</th><th className="font-medium">Sellers offer</th></tr></thead>
        <tbody>{depth.map((level, i) => <tr key={i} className="border-t border-line-soft">
          <td className="py-1.5">{count(level[1])}</td><td className="text-gain">{price(level[0])}</td><td className="text-loss">{price(level[2])}</td><td>{count(level[3])}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="num text-[15px]">{depth[0][0] > 0 && depth[0][2] > 0 && <>Spread {price(depth[0][2] - depth[0][0])} · </>}
        {bid + ask > 0 && <>{pct01(bid / (bid + ask), 0)} of the five-level quantity is on the buy side · </>}
        All waiting: buy {count(quote?.total_buy)}, sell {count(quote?.total_sell)} · traded today {count(quote?.volume)}</p>
    </>}
    <Note>This is what ICICI sends live for a share: last price, the five best bids and offers with their quantities, and totals. It does not send the orders behind each price or a history of the book, so past books cannot be studied unless we record them. Whether the buy side share predicts the next move has not been tested.</Note>
  </section>;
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

const dayOf = (at: number, venue: Venue) => new Date(at + offsetMs(at, venue)).toISOString().slice(0, 10);

/** `share` is the ICICI code of a stock, which has a live price and book of its own. */
export function SessionPanel({venue, query, profile, name, paused, share = ""}: {
  venue: Venue; query: string; profile: string; name: string; paused: boolean; share?: string;
}) {
  const stored = venue === "us";
  const choice = useChartChoice("tl-chart-day", 5);
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const {data, error, login} = useMarketData<Result>("/api/live/bars?" + query, stored ? 0 : minute, paused);
  const bars = data?.bars ?? [];
  const read = readSession(bars, venue);
  const day = read && sessionDay(read.last.at, venue === "india");
  const history = useMarketData<Result>(`/api/live/history?${query}&tf=${choice.tf}`, 0, paused);
  const tail = useMarketData<Result>(venue === "crypto" ? `/api/live/history?${query}&tf=${choice.tf}&tail=1` : "", 3000, paused);
  const live = useShare(share, paused);
  const profiled = useMarketData<Profile>(profile && read && !read.gap ? "/api/live/profile?" + profile : "", 0, paused, day ?? undefined);

  // Older bars come from `history`, the session being read from the one minute bars, the newest price from the stream.
  const older = history.data?.bars ?? [];
  let drawn: SessionBar[];
  if (venue === "crypto" && older.length) {
    const merged = new Map(older.map((b) => [b.at, b]));
    for (const b of tail.data?.bars ?? []) merged.set(b.at, b);
    drawn = [...merged.values()].sort((a, b) => a.at - b.at);
  } else {
    const first = bars.length ? dayOf(bars[0].at, venue) : "";
    drawn = group([...older.filter((b) => !first || dayOf(b.at, venue) < first), ...bars], choice.tf, venue);
  }
  if (live.quote?.ltp && dayOf(live.quote.at, venue) === dayOf(now, venue)) {
    const at = new Date(live.quote.at + offsetMs(live.quote.at, venue)).toISOString().slice(11, 16);
    if (at >= "09:15" && at < "15:30") drawn = withPrice(drawn, live.quote.ltp, live.quote.at, choice.tf, venue);
  }
  if (!read) return <section className="space-y-2" aria-label={name}>
    <h2 className="text-[22px] font-semibold">{login ? "Connect ICICI Direct to see today" : data ? "No trading to show yet" : error ? "Today’s prices did not load" : "Reading today’s prices"}</h2>
    <p className="max-w-[70ch] text-[16px] text-dim">{error || (paused ? "Paused." : data ? "No completed one-minute bars in this session." : "This page shows one-minute prices, whether the day is trending or range bound, and how far it usually moves from here.")}</p>
    <div className="mt-2 flex flex-wrap gap-2">
      {login && <Link className="btn-primary" href="/app/brokers">Open Brokers</Link>}
      {!stored && (data || login) && <Link className="btn" href="/app/markets/next">Prepare for the next session</Link>}
    </div>
  </section>;
  const {last, gap, regime, explanation, efficiency, rv, hi, lo} = read;
  const newest = drawn.at(-1)?.close ?? last.close;
  const close = last.close;
  const today = dayOf(now || last.at, venue);
  const past = !stored && venue === "india" && now > 0 && day !== today;
  const ended = venue === "india" && (past || clock(last.at, venue) === "15:29");
  const shut = venue === "india" && now > 0 && (ended || clock(now, venue) >= "15:30" || clock(now, venue) < "09:15");
  const delayed = !stored && !shut && now - last.at > 180_000;
  const sample = !paused && !gap && !delayed && !shut ? profiled.data?.points[bars.length] : null;
  const counted = profiled.data;
  const state = stored ? "Stored data" : paused ? "Paused" : shut ? "Market closed" : delayed ? "Late data" : "Live";
  const change = newest / bars[0].open - 1;
  const range = sample ? {low: close * (1 + sample.low), high: close * (1 + sample.high)} : null;
  // "Usually" is said only when both sides held on at least half of the later days they were checked on.
  const usual = range && sample?.coverage != null && sample.coverage >= .5;
  const later = sample?.coverage != null && counted ? Math.round(sample.coverage * 10) : null;
  const previous = older.filter((b) => dayOf(b.at, venue) < dayOf(bars[0].at, venue)).at(-1);
  const levels = [
    ...(!gap && bars.length >= 15 ? [{price: hi, label: "First 15 min high"}, {price: lo, label: "First 15 min low"}] : []),
    ...(previous && choice.tf < 1440 ? [{price: previous.close, label: venue === "crypto" ? "Close at 00:00 UTC" : "Previous close"}] : []),
    ...(range ? [{price: range.high, label: "Usual high from here", strong: true}, {price: range.low, label: "Usual low from here", strong: true}] : []),
  ];
  return <section className="space-y-5" aria-label={name}>
    <div className="num flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <strong className="text-[26px] font-semibold leading-none">{price(newest)}</strong>
      {!gap && <span className={`text-[16px] ${change < 0 ? "text-loss" : "text-gain"}`}>{change > 0 ? "+" : ""}{pct01(change,2)} since the open</span>}
      <span className="ml-auto text-[14px] text-mute">{state} · {data?.source}, {sessionDay(last.at, venue === "india")}, complete to {clock(last.at + minute,venue)} {ZONES[venue]}</span>
    </div>
    <h2 className="max-w-[40ch] text-[24px] font-semibold leading-snug sm:text-[28px]">
      {delayed ? "The prices are late, so the day is not read."
        : <>{past && `Last session, ${day}: `}{DAY[regime] ?? regime} {usual && `The rest of the day usually stays between ${price(range.low)} and ${price(range.high)}.`}</>}
    </h2>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ChartControls choice={choice}/>
        {shut && <Link className="btn-primary" href="/app/markets/next">Prepare for the next session</Link>}
      </div>
      {drawn.length > 0 && <PriceChart bars={drawn} style={choice.style} tf={choice.tf} venue={venue} live={!stored} levels={levels}
        fit={`${query}:${choice.tf}:${history.data ? "all" : "day"}`}
        label={`${name}, ${choice.style === "line" ? "closing prices" : "candles"} of ${tfName(choice.tf)}`}/>}
      {history.error && <p className="hint">Earlier bars did not load: {history.error}</p>}
    </div>
    <Note>{range && counted ? `The two "usual" lines answer: from this minute of the day, how far did price go up and down before the close on the last ${counted.sessions} days? The high line is exceeded on 1 day in 10 and the low line is broken on 1 day in 10, measured on those days. ${later != null ? `Checked on later days, price stayed inside both about ${later} times in 10.` : "There are too few days to check how often both held."}` : shut ? "The session is over, so there is no usual range for the rest of it." : "The lines for the usual high and low appear when there are enough stored past days."} {!delayed && explanation}</Note>
    {share && <Book {...live}/>}
    <div className="grid gap-x-10 gap-y-6 border-t border-line pt-5 md:grid-cols-2 xl:grid-cols-3">
      <Facts title="What the day looks like" rows={[
        ["Type of day", delayed ? "Not read" : regime === "Range-like" ? "Range bound" : regime],
        ["Moves that went somewhere", gap || bars.length < 15 ? "—" : pct01(efficiency,0)],
        ["Swings against a usual day", sample && sample.rv50 > 0 ? `${(rv/sample.rv50).toFixed(2)} times` : "—"],
        ["Most it usually rises from here", sample ? `${sample.high > 0 ? "+" : ""}${pct01(sample.high,2)}` : "—"],
        ["Most it usually falls from here", sample ? pct01(sample.low,2) : "—"],
      ]}>{!sample && profile && <p className="hint mt-2">{shut ? "The session has ended." : paused || delayed || gap ? "The past-days comparison is off for now." : profiled.error || "Reading past sessions."}</p>}</Facts>
      <section className="space-y-3 text-[15.5px] leading-relaxed xl:col-start-3"><h3 className="text-[18px] font-semibold">Before you pick a strategy</h3>
        <p>This describes the last 30 minutes. It has not been tested as a signal, and a quiet morning can still end in a big move.</p>
        <Link href="/app/strategies/new" className="btn-primary">Test an idea on past days</Link>
      </section>
      <section className="space-y-2 text-[15px] text-dim xl:col-start-2 xl:row-start-1"><h3 className="text-[18px] font-semibold text-text">How this is worked out</h3>
        <p><b className="font-semibold text-text">Type of day:</b> net movement divided by total movement over the last 15 to 30 minutes. 20% or less is range bound, 50% or more is trending.</p>
        {counted && counted.sessions > 0 && <p><b className="font-semibold text-text">Usual high and low:</b> {counted.sessions} full days, {counted.first} to {counted.last}. They are the 10th percentile of the remaining lows and the 90th of the remaining highs at this minute. Each check uses only earlier days.</p>}
      </section>
    </div>
  </section>;
}
