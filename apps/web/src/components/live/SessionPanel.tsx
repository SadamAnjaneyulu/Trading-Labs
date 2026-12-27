"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { clock, minute, readSession, sessionDay, type Profile, type Venue } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import { pct01 } from "@/lib/format";
import { offsetMs, tfName, ZONES } from "@/lib/live/candles";
import { assemble, dayOf, HOURS } from "@/lib/live/assemble";
import { loadAlerts, newAlert, reached, saveAlerts, type Alert } from "@/lib/live/alerts";
import { OPTION_COINS } from "@/lib/live/deribitOptions";
import { sessionInput } from "@/lib/live/session";
import { SPLITS, type Split } from "@/lib/live/layouts";
import { WATCH } from "@/lib/markets";
import { dayLevels, liveLine } from "@/lib/live/dayLevels";
import { useIndexTick } from "@/lib/live/indexTick";
import type { Blocks15 as Fifteen, Intraday, Morning, Outlook } from "@/lib/engine";
import type { Quote } from "@/lib/live/types";
import { ChartControls, price, PriceChart, useChartChoice, type Level } from "./PriceChart";
import type { Box } from "./chartPrimitives";
import { DuringDay } from "./DuringDay";
import { ForecastRecord } from "./ForecastRecord";
import { MorningCard } from "./MorningCard";
import { Blocks15 } from "./Blocks15";
import { NextSession } from "./NextSession";
import { useOverlays, type Overlay } from "./overlays";
import { useIndicators } from "./chartMenus";
import { ReplayBar } from "./ReplayBar";
import { SidePanel, type Optionable, type SideTab } from "./SidePanel";
import { SplitChart, useCompare } from "./SplitChart";
import { useMarketData, type BarsResult } from "./useMarketData";
import { indices, isUsLive, usLate } from "@/lib/live/session";
import { useReading } from "./useReading";
import { useSeries } from "./useSeries";
import { Note } from "../ui";

type Result = BarsResult;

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

/** The newest US price, asked every 5 seconds while the page is open. */
function useUsQuote(product: string, symbol: string, paused: boolean) {
  const [tick, set] = useState<{price: number; at: number}>();
  useEffect(() => {
    set(undefined);
    if (!product || paused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function ask() {
      try {
        const response = await fetch("/api/live/bars?" + new URLSearchParams({venue: "us", product, symbol, quote: "1"}), {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])});
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok) set({price: body.price, at: body.at});
        else if (response.status < 500) return;
      } catch { if (controller.signal.aborted) return; }
      timer = setTimeout(ask, 5000);
    }
    void ask();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [product, symbol, paused]);
  return tick;
}

const count = (n?: number) => (n == null ? "—" : n.toLocaleString("en-IN"));

/** The five best prices each side of a share, as a table. */
function BookTable({quote}: {quote?: ShareQuote}) {
  const depth = quote?.depth ?? [];
  return <table className="num w-full text-right text-body">
    <thead><tr className="text-mute"><th className="py-1 font-medium">Buyers want</th><th className="font-medium">Bid</th><th className="font-medium">Ask</th><th className="font-medium">Sellers offer</th></tr></thead>
    <tbody>{depth.map((level, i) => <tr key={i} className="border-t border-line-soft">
      <td className="py-1.5">{count(level[1])}</td><td className="text-gain">{price(level[0])}</td><td className="text-loss">{price(level[2])}</td><td>{count(level[3])}</td>
    </tr>)}</tbody>
  </table>;
}

function Book({quote, error}: {quote?: ShareQuote; error?: string}) {
  const depth = quote?.depth ?? [];
  const bid = depth.reduce((sum, level) => sum + level[1], 0), ask = depth.reduce((sum, level) => sum + level[3], 0);
  return <section className="space-y-2 border-t border-line pt-5" aria-label="Order book">
    <h3 className="text-title font-semibold">Order book, five best prices each side</h3>
    {!depth.length ? <p className="hint">{error || "Waiting for ICICI to send the book. It arrives while the market is open."}</p> : <>
      <div className="max-w-[560px] overflow-x-auto"><BookTable quote={quote} /></div>
      <p className="num text-body">{depth[0][0] > 0 && depth[0][2] > 0 && <>Spread {price(depth[0][2] - depth[0][0])} · </>}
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

type View = "morning" | "blocks" | "during" | "next" | "record";
/** The indices with fixed 15 minute ranges. */
const RANGED = ["market=nse&symbol=NIFTY", "market=nse&symbol=BANKNIFTY", "market=bse&symbol=SENSEX"];
/** The longer, still pictures of each forecast, opened by a button under the chart. */
function Forecasts({ views, view, show, children }: { views: [View, string][]; view: View | ""; show: (v: View | "") => void; children: React.ReactNode }) {
  if (!views.length) return null;
  return <section className="space-y-4 border-t border-line pt-5" aria-label="Forecasts">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-2 text-title font-semibold">Full forecast</h3>
      {views.map(([v, label]) => <button key={v} type="button" aria-expanded={view === v} className={view === v ? "btn-primary" : "btn"} onClick={() => show(view === v ? "" : v)}>{label}</button>)}
    </div>
    {children}
  </section>;
}

/** `share` is the ICICI code of a stock, which has a live price and book of its own. */
/** Time left to the close of an India or US session, as hours and minutes. */
function closeIn(now: number, venue: Venue): string {
  const [h, m] = clock(now, venue).split(":").map(Number);
  const [ch, cm] = (HOURS[venue]?.[1] ?? "24:00").split(":").map(Number);
  const left = Math.max(0, ch * 60 + cm - (h * 60 + m));
  return left >= 60 ? `${Math.floor(left / 60)} h ${left % 60} min` : `${left} min`;
}

export function SessionPanel({venue, query, profile, name, paused, share = ""}: {
  venue: Venue; query: string; profile: string; name: string; paused: boolean; share?: string;
}) {
  const asked = new URLSearchParams(query);
  const usLive = venue === "us" && isUsLive(asked.get("product")) ? asked.get("product")! : "";
  const stored = venue === "us" && !usLive;
  const hours = stored ? null : HOURS[venue];
  /** How late this feed is by design, as Yahoo shows CME futures. */
  const late = usLate(usLive, asked.get("symbol") ?? "") * minute;
  const series = Object.fromEntries(new URLSearchParams(profile)) as {market?: string; symbol?: string};
  const nifty = venue === "india" && asked.get("product") === "cash" && profile === "market=nse&symbol=NIFTY";
  const ranged = venue === "india" && asked.get("product") === "cash" && RANGED.includes(profile);
  const choice = useChartChoice("tl-chart-day", 5);
  const [on, flip, setOverlays] = useOverlays();
  const [indicators, flipIndicator, setIndicators] = useIndicators();
  const [view, show] = useState<View | "">("");
  const [monitor, setMonitor] = useState(false);
  const [sideTab, setSideTab] = useState<SideTab>("Today");
  // The side panel starts open where there is room beside the chart, and stays as it was last left.
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem("tl-monitor"); } catch { /* storage is blocked: go by the width */ }
    setMonitor(saved == null ? window.innerWidth >= 1280 : saved === "1");
  }, []);
  const showMonitor = (open: boolean) => { setMonitor(open); try { localStorage.setItem("tl-monitor", open ? "1" : "0"); } catch { /* nothing to remember it in */ } };
  const [charts, setCharts] = useState<{ split: Split; tfs: number[] }>({ split: 1, tfs: [15, 60, 1440] });
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("tl-split") ?? "null");
      if (SPLITS.includes(saved?.split) && saved.tfs?.length === 3) setCharts(saved);
    } catch { /* storage is blocked: one chart */ }
  }, []);
  const keepCharts = (next: { split: Split; tfs: number[] }) => { setCharts(next); try { localStorage.setItem("tl-split", JSON.stringify(next)); } catch { /* nothing to remember it in */ } };
  const [against, setAgainst] = useState("");
  /** While replaying, the time of the last bar shown. */
  const [until, setUntil] = useState<number | null>(null);
  // A longer bar would hold what came after the replayed moment, so changing the timeframe ends the replay.
  useEffect(() => setUntil(null), [choice.tf]);
  const drawKey = `${venue}:${asked.get("product")}:${asked.get("symbol")}`;
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => { setAlerts(loadAlerts(drawKey)); }, [drawKey]);
  const keepAlerts = (next: Alert[]) => { setAlerts(next); saveAlerts(drawKey, next); };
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
  const indiaTick = useIndexTick(venue === "india" && asked.get("product") === "cash" && !share ? asked.get("symbol") ?? "" : "");
  const usTick = useUsQuote(usLive, asked.get("symbol") ?? "", paused);
  const tick = usLive ? usTick : indiaTick;
  const profiled = useMarketData<Profile>(profile && day ? `/api/live/profile?${profile}&day=${day}` : "", 0, paused, day ?? undefined);

  // An index has no traded volume of its own, so its volume comes from the future that expires next.
  const indexCode = venue === "india" && !share && asked.get("product") === "cash" && indices.some(([code]) => code === asked.get("symbol")) ? asked.get("symbol")! : "";
  const wantsVolume = indicators.volume || indicators.vwap || indicators.bands || indicators.profile || indicators.previous;
  const listed = useMarketData<{dates: string[]}>(indexCode && wantsVolume ? `/api/live/futures?venue=india&symbol=${indexCode}` : "", 0, paused);
  const near = indexCode ? listed.data?.dates[0] : undefined;
  const contract = near && choice.tf < 1440 ? `venue=india&product=future&symbol=${indexCode}&expiry=${near}` : "";
  const futureToday = useMarketData<Result>(contract ? "/api/live/bars?" + contract : "", minute, paused);
  const futureBefore = useMarketData<Result>(contract ? `/api/live/history?${contract}&tf=${choice.tf}` : "", 0, paused);

  // The forecasts that need today's first price or today's bars are asked only while today's session is on screen.
  const isToday = !!day && now > 0 && day === dayOf(now, venue);
  // The day's opening price, only when the first bar really is the open. Levels are not set from a later price.
  const open = bars.length && clock(bars[0].at, venue) === (venue === "india" ? "09:15" : venue === "us" ? "09:30" : "00:00") ? bars[0].open : 0;
  const morning = useSeries<Morning>(nifty && isToday && open && on.levels ? `/api/markets/morning?${new URLSearchParams({open: String(open)})}` : "");
  const wantsDuring = nifty && isToday && !paused && (on.update || view === "during");
  const wantsBlocks = ranged && isToday && !paused && (on.ranges || view === "blocks");
  const during = useReading<Intraday>("/api/markets/morning/now", wantsDuring);
  const blocks = useReading<Fifteen>(`/api/markets/blocks15?symbol=${series.symbol}`, wantsBlocks);
  const outlook = useSeries<Outlook>(profile && on.tomorrow ? `/api/markets/outlook?${profile}&days=5` : "");

  const streamed = share ? live.quote?.ltp ? {price: live.quote.ltp, at: live.quote.at} : undefined : paused ? undefined : tick;
  const { drawn, fine, older, ticking } = assemble({
    venue, tf: choice.tf, today: bars, history: history.data?.bars ?? [], tail: venue === "crypto" ? tail.data?.bars : undefined,
    futureToday: contract ? futureToday.data?.bars ?? [] : undefined, futureBefore: contract ? futureBefore.data?.bars ?? [] : undefined,
    streamed, now, late, stored,
  });
  const traded = fine.some((b) => (b.volume ?? 0) > 0);
  const volumeNote = indexCode
    ? choice.tf >= 1440 ? "Daily and weekly index charts have no volume: an index does not trade, and its future has not traded that long."
      : near && traded ? `Volume, VWAP and the volume profile use the ${near} ${name} future, because an index does not trade. They are the index’s own prices weighted by that volume. Before the contract became the nearest one it traded little, so older volume is small.`
      : wantsVolume ? futureToday.error || futureBefore.error || listed.error || "Reading the future’s volume." : ""
    : stored && !traded ? "No volume is stored for this series." : "";

  // Another instrument on the same clock can be drawn over this one.
  const others = stored ? [] : WATCH.filter((g) => g.venue === venue).flatMap((g) => g.items)
    .filter((i) => i.symbol !== asked.get("symbol") && !(i.us && i.us !== "index" && i.us !== "stock" && i.us !== "futures"));
  const other = others.find((i) => `${i.venue}:${i.symbol}` === against);
  const compareQuery = !other ? "" : other.venue === "us" ? new URLSearchParams({ venue: "us", product: other.us!, symbol: other.symbol }).toString()
    : sessionInput(other.venue, other.venue === "crypto" ? "spot" : other.stock ? "stock" : "cash", other.symbol).query;
  const compared = useCompare(compareQuery, venue, choice.tf, paused, stored);

  // Replay shows only what was there by then.
  const replaying = until != null;
  const end = until == null ? undefined : until + choice.tf * minute;
  let cursor = drawn.length - 1;
  if (until != null) while (cursor > 0 && drawn[cursor].at > until) cursor--;
  const seen = until == null ? drawn : drawn.slice(0, cursor + 1);
  const seenFine = end == null ? fine : fine.filter((b) => b.at < end);

  const latest = drawn.at(-1)?.close;
  useEffect(() => {
    if (stored || paused || latest == null || !bars.length) return;
    const next = reached(alerts, bars, latest, Date.now());
    if (next !== alerts) keepAlerts(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keepAlerts` only writes `next`
  }, [alerts, bars, latest, stored, paused]);

  const views: [View, string][] = [
    ...(nifty ? [["morning", "9:15 forecast"]] as [View, string][] : []),
    ...(ranged ? [["blocks", "15 minute ranges"]] as [View, string][] : []),
    ...(nifty ? [["during", "Rest of the day"]] as [View, string][] : []),
    ...(series.market && series.symbol ? [["next", "Next session"]] as [View, string][] : []),
    ...(nifty ? [["record", "Past forecasts"]] as [View, string][] : []),
  ];
  const full = <Forecasts views={views} view={view} show={show}>
    {view === "morning" && <MorningCard open={isToday && open ? open : undefined} />}
    {view === "blocks" && <Blocks15 symbol={series.symbol!} name={name} shared={wantsBlocks ? blocks : undefined} />}
    {view === "during" && <DuringDay shared={wantsDuring ? during : undefined} />}
    {view === "next" && series.market && series.symbol && <NextSession market={series.market} symbol={series.symbol} name={name} india={venue === "india"} />}
    {view === "record" && <ForecastRecord />}
  </Forecasts>;

  if (!read) return <div className="space-y-6">
    <section className="space-y-2" aria-label={name}>
      <h2 className="text-figure font-semibold">{login ? "Connect ICICI Direct to see today" : data ? "No trading to show yet" : error ? "Today’s prices did not load" : "Reading today’s prices"}</h2>
      <p className="max-w-[70ch] text-lead text-dim">{error || (paused ? "Paused." : data ? "No completed one-minute bars in this session." : "This page shows one-minute prices, what the price is doing, and today’s levels.")}</p>
      {login && <div className="mt-2"><Link className="btn-primary" href="/app/brokers">Open Brokers</Link></div>}
    </section>
    {full}
  </div>;

  const {last, gap, regime, explanation, efficiency, rv, hi, lo} = read;
  const newest = latest ?? last.close;
  const today = dayOf(now || last.at, venue);
  const lastMinute = hours ? clock(Date.parse(`2000-01-01T${hours[1]}:00Z`) - minute, "crypto") : "";
  const past = !!hours && now > 0 && day !== today;
  const ended = !!hours && (past || clock(last.at, venue) === lastMinute);
  const shut = !!hours && now > 0 && (ended || clock(now, venue) >= hours[1] || clock(now, venue) < hours[0]);
  const delayed = !stored && !shut && !ticking && now - last.at > 180_000 + late;
  const sample = !paused && !gap && !delayed && !shut ? profiled.data?.points[bars.length] : null;
  const counted = profiled.data;
  const state = stored ? "Stored data" : paused ? "Paused" : shut ? "Market closed" : delayed ? "Late data" : late ? `${late / minute} min late` : ticking ? "Live" : "Live, once a minute";
  const change = newest / bars[0].open - 1;
  const previous = older.filter((b) => dayOf(b.at, venue) < dayOf(bars[0].at, venue)).at(-1);

  // What is drawn, and for each thing drawn a line saying what it rests on.
  const levels: Level[] = [];
  const basis: string[] = [];
  let upper: number | undefined, lower: number | undefined;
  const share100 = (k: number, n: number) => pct01(n ? k / n : 0, 0);
  if (on.levels) {
    const card = nifty && isToday && morning.data?.date === day ? morning.data : undefined;
    const waiting = nifty && isToday && open && !card && !morning.error;
    if (card) {
      for (const l of card.levels) levels.push({price: l.price, label: `${l.sd > 0 ? "+" : "−"}${Math.abs(l.sd)} SD`, strong: Math.abs(l.sd) === 1});
      const up = card.levels.find((l) => l.sd === 1), down = card.levels.find((l) => l.sd === -1);
      upper = up?.price; lower = down?.price;
      basis.push(`Today’s levels are the 9:15 forecast: 1 and 2 standard deviations from the open of ${price(card.open)}. They stay where they are all day.${up && down ? ` On past days price went beyond +1 SD on ${share100(up.reached, up.of)} and beyond −1 SD on ${share100(down.reached, down.of)}.` : ""}${card.stale ? ` The stored data ends on ${card.data_to}, so download newer days first.` : ""}`);
    } else if (!waiting && counted && open) {
      const fixed = dayLevels(open, counted);
      if (fixed) {
        upper = fixed.high; lower = fixed.low;
        levels.push({price: fixed.high, label: "Day upper level", strong: true}, {price: fixed.low, label: "Day lower level", strong: true});
        basis.push(`Today’s levels are set at the open and do not move. They are how far price went above and below its open on the last ${fixed.sessions} days before this one (${counted.first} to ${counted.last}): each was passed on 1 day in 10.${fixed.coverage != null ? ` Checked on later days, price stayed inside both about ${Math.round(fixed.coverage * 10)} times in 10.` : ""}`);
      }
    }
  }
  if (on.update && !shut && !replaying) {
    if (nifty && during.data?.date === day) {
      for (const l of during.data.levels.filter((l) => Math.abs(l.sd) === 1)) levels.push({price: l.price, label: `Update ${l.sd > 0 ? "+" : "−"}1 SD`});
      basis.push(`Update: ±1 SD from the price at ${during.data.as_at}, redone every 5 minutes. On newer days it was no better than keeping the 9:15 levels.`);
    } else if (!nifty && sample) {
      levels.push({price: last.close * (1 + sample.high), label: "Usual high from now"}, {price: last.close * (1 + sample.low), label: "Usual low from now"});
      basis.push("Update: how far price usually still goes from this minute of the day, measured from the latest price. These two lines move as price moves.");
    }
  }
  // The boxes stay after the close: they are the day's record, and none of them moves.
  let boxes: Box[] | undefined;
  const fixed = blocks.data;
  if (on.ranges && ranged && fixed && fixed.date === day && choice.tf <= 15) {
    const at = (clock: string) => Date.parse(`${fixed.date}T${clock}:00+05:30`);
    boxes = fixed.blocks.map((b) => ({from: at(b.from), to: at(b.to), low: b.ranges.stays["80"].low, high: b.ranges.stays["80"].high,
      outerLow: b.ranges.stays["90"].low, outerHigh: b.ranges.stays["90"].high}));
    const current = fixed.blocks[fixed.blocks.length - 1];
    basis.push(`15 minute ranges: the shaded box is where price stayed for a whole block about 8 times in 10 on past days, the dashed outline 9 in 10. Each box was fixed when its block started. ${current.from} to ${current.to}: ${price(current.ranges.stays["80"].low)} to ${price(current.ranges.stays["80"].high)}. It says nothing about direction.`);
  } else if (on.ranges && ranged && choice.tf > 15) basis.push("The 15 minute boxes are drawn on charts of 15 minutes or less.");
  if (shut && on.update && !stored) basis.push("The update lines are drawn only while the market is open.");
  if (on.tomorrow && outlook.data && !replaying) {
    for (const r of outlook.data.reach.rows.filter((r) => r.chance < 0.5)) levels.push({price: r.price, label: `Next, 1 in ${Math.round(1 / r.chance)} ${r.side}`});
    basis.push(`Next session means the one after ${outlook.data.last}, the last day in the stored data: prices it reaches 1 day in 4 and 1 day in 10.`);
  }
  if (on.opening) {
    if (!gap && bars.length >= 15 && (end == null || end >= bars[0].at + 15 * minute)) levels.push({price: hi, label: "First 15 min high"}, {price: lo, label: "First 15 min low"});
    if (previous && choice.tf < 1440) levels.push({price: previous.close, label: venue === "crypto" ? "Close at 00:00 UTC" : "Previous close"});
  }
  // Today's lines were not known on an earlier day, and a box had not been drawn before its block began.
  if (until != null) {
    if (dayOf(until, venue) !== day) { levels.length = 0; basis.length = 0; boxes = undefined; }
    else boxes = boxes?.filter((b) => b.from <= until);
  }
  const trouble = [on.levels && morning.error, on.update && during.error, on.ranges && blocks.error, on.tomorrow && outlook.error].filter(Boolean);

  const toggles: [Overlay, string][] = [
    ...(profile ? [["levels", "Today’s levels"]] as [Overlay, string][] : []),
    ...(profile && !stored ? [["update", "Update from now"]] as [Overlay, string][] : []),
    ...(ranged ? [["ranges", "15 minute ranges"]] as [Overlay, string][] : []),
    ...(profile ? [["tomorrow", "Next session"]] as [Overlay, string][] : []),
    ["opening", "Opening range"],
  ];

  const symbol = asked.get("symbol") ?? "";
  const options: Optionable | null = share || stored ? null : venue === "india" && asked.get("product") !== "stock" ? { venue, symbol }
    : venue === "crypto" && (OPTION_COINS as readonly string[]).includes(symbol) ? { venue, symbol } : null;
  const rows: [string, string][] = replaying ? [["Replay", "Live figures are hidden"]] : [
    ["Session", shut ? "closed" : hours ? `${closeIn(now, venue)} to the close` : state],
    ["Price", price(newest)],
    ["From the open", gap ? "n/a" : `${change > 0 ? "+" : ""}${pct01(change, 2)}`],
    ["To upper level", upper ? `${pct01(upper / newest - 1, 2)} (${price(upper)})` : "off"],
    ["To lower level", lower ? `${pct01(lower / newest - 1, 2)} (${price(lower)})` : "off"],
    ["Previous close", previous ? `${price(previous.close)} (${pct01(newest / previous.close - 1, 2)})` : "n/a"],
    ["First 15 min", !gap && bars.length >= 15 ? `${price(lo)} to ${price(hi)}` : "n/a"],
  ];
  const depth = replaying ? <p className="hint px-3.5 py-3">The live book is hidden while replaying.</p>
    : share ? <div className="space-y-2 px-3.5 py-3">{live.quote?.depth?.length ? <BookTable quote={live.quote} />
      : <p className="hint">{live.error || "Waiting for ICICI to send the book. It arrives while the market is open."}</p>}</div>
    : venue === "crypto" ? <p className="hint px-3.5 py-3">The full order book of this coin is on its <Link className="underline" href={`/app/markets/book?at=${encodeURIComponent(`crypto:${symbol}`)}`}>order book page</Link>.</p>
    : <p className="hint px-3.5 py-3">No order book is read for this instrument. ICICI sends one for shares.</p>;
  const hit = alerts.filter((a) => a.hit);
  const segment = (on: boolean) => `h-8 cursor-pointer rounded-[4px] px-2.5 text-label ${on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`;

  return <section className="space-y-3" aria-label={name}>
    <div className="flex flex-wrap items-end gap-x-5 gap-y-3 border-b border-line pb-3">
      <div className="num">
        <strong className="block text-[34px] font-medium leading-none tracking-[-.02em]">{price(replaying ? seen.at(-1)!.close : newest)}</strong>
        {replaying ? <span className="mt-1.5 block text-label text-accent">Close of the last replayed bar</span> : <span className="mt-1.5 block text-label">
          {!gap && <span className={change < 0 ? "text-loss" : "text-gain"}>{change > 0 ? "+" : ""}{pct01(change,2)} </span>}
          <span className="text-mute">{state}, {data?.source}, {clock(last.at + minute,venue)} {ZONES[venue]}</span>
        </span>}
      </div>
      {!replaying && <dl className="flex flex-wrap gap-y-2 sm:ml-auto">
        {([
          ["Regime", delayed ? "Not read" : regime === "Range-like" ? "Range bound" : regime, false],
          ["Efficiency", gap || bars.length < 15 ? "n/a" : pct01(efficiency,0), true],
          ["Swings vs usual", sample && sample.rv50 > 0 ? `${(rv/sample.rv50).toFixed(2)}x` : "n/a", true],
          ["Usual rise left", sample ? `${sample.high > 0 ? "+" : ""}${pct01(sample.high,2)}` : "n/a", true],
          ["Usual fall left", sample ? pct01(sample.low,2) : "n/a", true],
          ["First 15 min", !gap && bars.length >= 15 ? `${price(lo)} to ${price(hi)}` : "n/a", true],
        ] as [string, string, boolean][]).map(([k, v, n]) => (
          <div key={k} className="border-l border-line px-3 first:border-l-0 sm:first:border-l">
            <dt className="text-caption text-mute">{k}</dt>
            <dd className={`text-body font-medium ${n ? "num" : ""}`}>{v}</dd>
          </div>
        ))}
      </dl>}
    </div>
    {replaying ? <h2 className="rounded-[var(--r-pane)] border border-line bg-panel px-3.5 py-2.5 text-lead font-medium">Replaying past bars. Live figures above and beside the chart are hidden. Sections further down the page stay live.</h2>
    : <h2 className="flex items-baseline gap-2.5 rounded-[var(--r-pane)] border border-line bg-panel px-3.5 py-2.5 text-lead font-medium leading-snug">
      <span aria-hidden className={`size-[7px] flex-none self-center rounded-full ${delayed || shut || stored ? "bg-mute" : "bg-gain shadow-[0_0_0_3px_var(--color-gain-soft)]"}`} />
      <span className="flex-1">{delayed ? "The prices are late, so the day is not read."
        : <>{past && `Last session, ${day}: `}{liveLine({price: newest, open: bars[0].open, regime: gap ? "Missing bars" : regime, high: upper, low: lower, past: shut || stored})}</>}</span>
      <span className="num flex-none text-caption font-normal text-mute">{clock(last.at + minute, venue)}</span>
    </h2>}
    {!replaying && hit.map((a) => <p key={a.id} role="status" className="flex flex-wrap items-center gap-3 rounded-[var(--r-pane)] border border-caution bg-panel px-3.5 py-2 text-body">
      <span className="flex-1">Price reached <b className="num font-semibold">{price(a.price)}</b> at <span className="num">{clock(a.hit!, venue)} {ZONES[venue]}</span>.</span>
      <button type="button" className="btn btn-sm" onClick={() => keepAlerts(alerts.filter((x) => x.id !== a.id))}>Dismiss</button>
    </p>)}
    <div className={monitor ? "grid gap-4 xl:grid-cols-[minmax(0,1fr)_306px]" : ""}>
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Charts on screen" className="num flex rounded-[var(--r-ctl)] border border-line-strong p-0.5">
          {SPLITS.map((n) => <button key={n} type="button" aria-pressed={charts.split === n} onClick={() => {
            keepCharts({ ...charts, split: n });
            // Charts only fit side by side once the panel beside them is out of the way.
            if (n > 1 && window.innerWidth < 1536) showMonitor(false);
          }} className={segment(charts.split === n)}>{n === 1 ? "1 chart" : `${n} charts`}</button>)}
        </div>
        {others.length > 0 && <label className="flex items-center gap-2 text-label text-dim">Compare
          <select className="input !h-9 !w-auto !py-0 text-label" value={other ? against : ""} onChange={(e) => setAgainst(e.target.value)}>
            <option value="">Nothing</option>
            {others.map((i) => <option key={`${i.venue}:${i.symbol}`} value={`${i.venue}:${i.symbol}`}>{i.label}</option>)}
          </select>
        </label>}
        {!replaying && <button type="button" className="btn btn-sm" disabled={drawn.length < 2} onClick={() => setUntil(drawn[Math.max(0, drawn.length - 60)].at)}>Replay</button>}
        <button type="button" className="btn btn-sm ml-auto" aria-expanded={monitor} onClick={() => showMonitor(!monitor)}>{monitor ? "Hide side panel" : "Side panel"}</button>
      </div>
      {until != null && <ReplayBar bars={drawn} until={until} set={setUntil} venue={venue} tf={choice.tf} />}
      {compared.error && <p className="hint" role="status">{other?.label} did not load: {compared.error}</p>}
      <div className={charts.split > 1 ? `grid gap-3 ${monitor ? "2xl:grid-cols-2" : "xl:grid-cols-2"}` : ""}>
      {seen.length > 0 && <PriceChart bars={seen} fine={seenFine} style={choice.style} tf={choice.tf} venue={venue} live={!stored && !replaying} levels={levels} boxes={boxes}
        short={charts.split > 1} drawKey={drawKey} alerts={replaying ? [] : alerts}
        compare={other && compared.bars.length ? { name: other.label, bars: end == null ? compared.bars : compared.bars.filter((b) => b.at < end) } : undefined}
        fit={`${query}:${choice.tf}:${history.data ? "all" : "day"}:${replaying ? "replay" : "live"}`}
        label={`${name}, ${choice.style === "line" || choice.style === "area" ? "closing prices" : "candles"} of ${tfName(choice.tf)}`}
        indicators={indicators} flip={flipIndicator} volumeNote={volumeNote}
        layout={{
          read: () => ({tf: choice.tf, style: choice.style, indicators, overlays: on, split: charts.split, tfs: charts.tfs}),
          apply: (saved) => {
            choice.set({tf: saved.tf, style: saved.style}); setIndicators(saved.indicators); setOverlays(saved.overlays);
            keepCharts({ split: saved.split ?? 1, tfs: saved.tfs?.length === 3 ? saved.tfs : charts.tfs });
          },
        }}
        controls={<ChartControls choice={choice}/>}
        extras={<div role="group" aria-label="Show on the chart" className="flex flex-wrap items-center gap-2">
          <span className="text-caption font-medium text-dim">Forecasts and levels</span>
          {toggles.map(([k, label]) => <button key={k} type="button" aria-pressed={on[k]} onClick={() => flip(k)}
            className={`h-8 cursor-pointer rounded-[var(--r-ctl)] border px-2.5 text-caption ${on[k] ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line-strong bg-panel text-dim hover:text-text"}`}>{label}</button>)}
        </div>}/>}
      {charts.tfs.slice(0, charts.split - 1).map((tf, i) => <SplitChart key={i} venue={venue} query={query} tf={tf} name={name} today={bars}
        setTf={(next) => keepCharts({ ...charts, tfs: charts.tfs.map((old, k) => (k === i ? next : old)) })}
        contract={indexCode && near ? `venue=india&product=future&symbol=${indexCode}&expiry=${near}` : ""} futureToday={futureToday.data?.bars}
        streamed={streamed} now={now} late={late} stored={stored} paused={paused} style={choice.style} indicators={indicators} drawKey={drawKey} levels={levels} end={end} />)}
      </div>
      {history.error && <p className="hint">Earlier bars did not load: {history.error}</p>}
      {trouble.length > 0 && <p className="hint" role="status">{trouble.join(" ")}</p>}
    </div>
    {monitor && <SidePanel tab={sideTab} pick={setSideTab} close={() => showMonitor(false)} rows={rows} levels={levels} basis={basis} newest={replaying ? seen.at(-1)!.close : newest}
      depth={depth} options={options} replaying={replaying} alerts={alerts} add={(at) => keepAlerts([...alerts, newAlert(at, newest, Date.now())])}
      remove={(id) => keepAlerts(alerts.filter((a) => a.id !== id))} live={!stored} paused={paused} />}
    </div>
    <Note>{basis.length ? basis.join(" ") : shut ? "The session is over." : "Turn on a line above to see it on the chart, with what it rests on."} {!delayed && !shut && !replaying && explanation}</Note>
    {!replaying && full}
    {share && !replaying && <Book {...live}/>}
  </section>;
}
