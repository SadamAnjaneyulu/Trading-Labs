"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Analysis, AnalyzedSlice, Chain, Forecast, ForecastRequest, HestonParams } from "@/lib/live/types";
import { smileNote, surfaceNote } from "@/lib/live/session";
import { atTheMoney, curveTrust, depthNote, garchNote, hestonTrust, moveRange, nearExpiries, NEAR_DAYS, sideImbalance, surface, VIEWS, withQuotes, type View } from "@/lib/live/view";
import { chainLine, dayMove, volLine } from "@/lib/live/read";
import { num, pct01 } from "@/lib/format";
import { solidFromSlices } from "@/lib/solid";
import { Matrix, Snapshot } from "../Plots";
import { ErrorNote, Kpi, Note, Verdict } from "../ui";
import { DayTable } from "./DayTable";
import { DaySize, IntradaySim } from "./IntradaySim";
import { useCryptoFeed, useIndiaFeed, type Feed } from "./feeds";
import { LiveOdds, LivePaths, MoveGauge, TomorrowSize } from "./LiveRead";
import { Positioning } from "./Positioning";
import { ChainTable, FitPanel, ForecastPanel, GarchAgainstIv, ImbalanceBars, Smile, StrikeDetail } from "./Panels";

const ANALYZE_EVERY_MS = 3_000;
const FORECAST_EVERY_MS = 60_000;
/** The 91 day Treasury bill cut off at RBI's auction of 16 December 2026. */
const INDIA_RATE = 6.13;

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error(out?.error ?? "The desk did not answer.");
  return out as T;
}

/** Sends the newest chain to the engine, one request at a time, and asks for a forecast once a minute. */
function useAnalysis(feed: Feed, rate: number, fitAll: boolean, daysPerYear: 252 | 365, key: string) {
  const [analysis, setAnalysis] = useState<{ data: Analysis; chain: Chain } | null>(null);
  const [forecast, setForecast] = useState<{ data: Forecast; expiry: string; input: AnalyzedSlice; at: string; closesNote: string } | null>(null);
  const [error, setError] = useState("");
  const [forecastError, setForecastError] = useState("");
  const latest = useRef(feed);
  latest.current = feed;

  useEffect(() => {
    setAnalysis(null); setForecast(null); setError(""); setForecastError("");
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let sent: Chain | null = null;
    let warm: HestonParams | undefined;
    let forecastAt = 0, forecasting = false;
    async function step() {
      const { chain, expiry, closes } = latest.current;
      if (chain && chain.at !== sent?.at && chain.slices.length && !latest.current.disconnected && !latest.current.error && Date.now() - Date.parse(chain.at) < 30_000) {
        sent = chain;
        try {
          const data = await post<Analysis>("/api/live/analyze", {
            now: chain.at, rate: rate / 100, slices: chain.slices, heston: true, start: warm,
            fit: fitAll ? undefined : [expiry],
            // ICICI's previous close belongs to the last day in the daily closes it sends.
            prev_at: daysPerYear === 252 && closes?.last ? `${closes.last}T15:30:00+05:30` : undefined,
          });
          if (stopped) return;
          setAnalysis({ data, chain });
          setError("");
          const slice = data.slices.find((s) => s.expiry === expiry);
          warm = slice && hestonTrust(data, slice).ok ? data.heston?.params : undefined;
          if (slice && closes && !forecasting && Date.now() - forecastAt >= FORECAST_EVERY_MS) {
            forecasting = true;
            forecastAt = Date.now();
            const atm = slice.rows.indexOf(atTheMoney(slice)!);
            const strikes = slice.rows.slice(Math.max(0, atm - 7), atm + 8).map((r) => r.strike);
            const request: ForecastRequest = {
              closes: closes.closes, days_per_year: daysPerYear, now: chain.at, expiry, forward: slice.forward,
              rate: rate / 100, strikes, heston: warm,
            };
            post<Forecast>("/api/live/forecast", request)
              .then((f) => { if (!stopped) { setForecast({ data: f, expiry, input: slice, at: chain.at, closesNote: `${closes.source} from ${closes.first} to ${closes.last}` }); setForecastError(""); } })
              .catch((e: Error) => { if (!stopped) setForecastError(e.message); })
              .finally(() => { forecasting = false; });
          }
        } catch (e) {
          if (stopped) return;
          setError(e instanceof Error ? e.message : "The calculation failed.");
          sent = null;
          warm = undefined;
        }
      }
      if (!stopped) timer = setTimeout(step, ANALYZE_EVERY_MS);
    }
    void step();
    return () => { stopped = true; clearTimeout(timer); };
  }, [key, rate, fitAll, daysPerYear]);

  return { analysis, forecast, error, forecastError };
}

/** What each view shows, said before any quote has arrived so nothing looks missing. */
const ABOUT: Record<Exclude<View, "Day">, string> = {
  Pricing: "Live bid and ask at each strike beside a fair price from a curve through the smile, with Greeks.",
  Volatility: "What a usual day is priced at right now, which side costs more, and the near expiries.",
  Garch: "How big a usual day is, and how much of it the price has used so far.",
  MonteCarlo: "Where the price can still go today, and how often a target is reached before a stop.",
  Positioning: "Where the open contracts sit, what changed since the last close and what that change looks like.",
  Depth: "Up to five levels of bids and offers for the chosen strike, and which side is heavier at each strike.",
};

/** Older than this, a snapshot is no longer compared with the model or acted on. */
const STALE_MS = 30_000;

/** True while `at` is recent. Draws once more when it stops being so, not every second. */
export function useRecent(at: string | undefined) {
  const [, redraw] = useState(0);
  const left = at ? STALE_MS - (Date.now() - Date.parse(at)) : 0;
  const recent = left > 0;
  useEffect(() => {
    if (!recent) return;
    const timer = setTimeout(() => redraw((n) => n + 1), STALE_MS - (Date.now() - Date.parse(at!)));
    return () => clearTimeout(timer);
  }, [at, recent]);
  return recent;
}

/** The only part that changes each second, so the tables and plots are left alone between quotes. */
export function Seconds({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{Math.max(0, Math.floor((now - Date.parse(since)) / 1000))}</>;
}

const price = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: v >= 1000 ? 0 : v >= 1 ? 2 : 5 });

/** With `view`, a parent owns the menu and this shows only that view; the feed keeps running when it changes. */
export function LiveOptions({where, symbol, paused, view}: {where: "india" | "crypto"; symbol: string; paused: boolean; view?: View}) {
  const [tab, setTab] = useState<View>("Pricing");
  const shown = view ?? tab;
  const [expiry, setExpiry] = useState("");
  const [rates, setRates] = useState({ india: INDIA_RATE, crypto: 0 });
  const [fitAll, setFitAll] = useState(false);
  const [strike, setStrike] = useState<number | null>(null);
  const india = useIndiaFeed(!paused && where === "india", symbol, expiry.slice(0, 10));
  const crypto = useCryptoFeed(!paused && where === "crypto", symbol, expiry);
  const live = where === "india" ? india : crypto;
  // Pausing closes the feed; the last picture stays on screen.
  const held = useRef(live);
  if (!paused) held.current = live;
  const feed = held.current;
  const key = `${where}/${symbol}/${feed.expiry || expiry}`;
  const { analysis, forecast, error, forecastError } = useAnalysis(feed, rates[where], fitAll, where === "india" ? 252 : 365, key);

  const data = analysis?.data;
  // The surface and its note keep to near expiries: intraday and swing trades do not use the far ones.
  const near = useMemo(() => {
    if (!data) return null;
    const kept = new Set(nearExpiries(data.slices.map((s) => s.expiry), 2, Date.parse(data.at) || Date.now()));
    return { ...data, slices: data.slices.filter((s) => kept.has(s.expiry)) };
  }, [data]);
  const solid = useMemo(() => (near ? solidFromSlices(near.slices) : null), [near]);
  const slice = data?.slices.find((s) => s.expiry === feed.expiry);
  const atm = slice && atTheMoney(slice);
  // Prices and books are shown as they arrive. The model's numbers stay as of its last run.
  const arrived = feed.chain?.slices.find((s) => s.expiry === slice?.expiry)?.quotes;
  const quoted = useMemo(() => (slice && arrived ? withQuotes(slice, arrived) : slice), [slice, arrived]);
  const picked = quoted?.rows.find((r) => r.strike === strike) ?? quoted?.rows.find((r) => r.strike === atm?.strike);
  const books = (right: "C" | "P") => arrived?.find((q) => q.strike === picked?.strike && q.right === right)?.depth;
  const at = analysis?.chain.at;
  const recent = useRecent(at);
  const calls = quoted && sideImbalance(quoted, "call"), puts = quoted && sideImbalance(quoted, "put");
  const grid = useMemo(() => near && surface(near), [near]);
  const fresh = !paused && !feed.error && !error && !feed.disconnected && recent;
  const actionable = !!(fresh && data && slice && curveTrust(slice).ok);
  const daysPerYear = where === "india" ? 252 : 365;
  const loginHint = <>ICICI options need today’s Breeze login. <Link className="underline" href="/app/brokers">Open Brokers</Link></>;
  const sameExpiry = forecast && forecast.expiry === slice?.expiry ? forecast : null;
  // Live readings: one day's move from option prices, and the price now as the forward less the carry to expiry.
  const daysLeft = sameExpiry?.data.days_left;
  const daySigma = fresh && slice?.atm_iv ? dayMove(slice.atm_iv, slice.T, daysLeft, daysPerYear) : null;
  const spot = slice ? slice.forward * Math.exp((-rates[where] / 100) * slice.T) : null;
  const close = feed.closes?.closes.at(-1);
  const step = slice ? Math.min(...slice.rows.slice(1).map((r, i) => r.strike - slice.rows[i].strike).filter((d) => d > 0)) : 0;
  const waiting = <p className="panel hint" role="status">Waiting for fresh option prices. This reading is live, so it is blank while the market is shut.</p>;
  // These two read the underlying's own bars, so they stay up when option quotes stop, as after the close.
  const gauge = daySigma != null && spot != null && !!close;
  const fromBars = shown === "MonteCarlo" ? <IntradaySim key={`${where}/${symbol}`} where={where} symbol={symbol} paused={paused} />
    : shown === "Garch" && !gauge ? <DaySize key={`${where}/${symbol}`} where={where} symbol={symbol} paused={paused} /> : null;

  const menu = !view && (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Option view">
      {(Object.keys(VIEWS) as View[]).map((v) => <button key={v} type="button" className={shown === v ? "btn" : "btn-ghost"}
        aria-pressed={shown === v} onClick={() => setTab(v)}>{VIEWS[v]}</button>)}
    </div>
  );

  if (shown === "Day") {
    // The same time basis for both: movement until expiry, spread evenly over the trading days left.
    const days = sameExpiry?.data.days_left;
    const years = sameExpiry ? sameExpiry.data.T / Math.max(sameExpiry.data.days_left, 1) : Math.min(slice?.T ?? 0, 1 / daysPerYear);
    const implied = fresh && slice?.atm_iv ? moveRange(slice.forward, slice.atm_iv, years) : null;
    const history = implied && slice && sameExpiry ? moveRange(slice.forward, sameExpiry.data.vol_to_expiry, years) : null;
    const span = days != null && days <= 1 ? "from now to expiry" : "in one day";
    return (
      <div className="space-y-4">
        {menu}
        <section className="panel space-y-3" aria-label="How far it can move">
          <h3 className="font-semibold">How far {symbol} can move {span}</h3>
          {implied && slice ? <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Kpi label="About 2 times in 3 it stays inside" value={`${price(implied.one[0])} – ${price(implied.one[1])}`} note={`±${pct01(implied.sigma, 2)} from option prices`} />
              <Kpi label="About 19 times in 20 it stays inside" value={`${price(implied.two[0])} – ${price(implied.two[1])}`} note={`±${pct01(2 * implied.sigma, 2)} from option prices`} />
              <Kpi label="From past prices (GARCH), 2 in 3" value={history ? `${price(history.one[0])} – ${price(history.one[1])}` : "—"} note={history ? `±${pct01(history.sigma, 2)}` : "Waiting for daily closes"} />
            </div>
            <Note>These are ranges, not a maximum and not a direction. They centre on {price(slice.forward)}, the price the options imply now. {days != null && days > 1
              ? `The movement priced until the ${slice.expiry.slice(0, 10)} expiry is spread evenly over the ${num(days, 1)} trading days left.`
              : `They use the ${slice.expiry.slice(0, 10)} expiry’s volatility.`} The “2 in 3” and “19 in 20” assume a bell curve. Real markets jump outside more often, and these ranges have not been tested here.</Note>
          </> : <p className="hint">{feed.login ? loginHint : feed.error || error || (paused ? "Paused." : "Waiting for fresh option prices…")}</p>}
        </section>
      </div>
    );
  }

  if (feed.login && !slice) return <div className="space-y-4">{menu}{fromBars ?? <section className="panel space-y-2"><h3 className="font-semibold">{VIEWS[shown]}</h3><p className="text-sm text-dim">{ABOUT[shown]}</p><p className="hint">{loginHint}</p></section>}</div>;
  return (
    <div className="space-y-4">
      {menu}
      <div className="flex flex-wrap items-end gap-3">
        <h2 className="mr-auto pb-1 font-semibold">{symbol} options <span className="ml-1 text-xs font-normal text-dim">{where === "india" ? "ICICI Breeze · INR" : "Binance · USDT"}</span></h2>
        <label className="field">Expiry
          <select className="input num" value={feed.expiry || expiry} onChange={(e) => { setExpiry(e.target.value); setStrike(null); }} disabled={paused || !feed.expiries.length}>
            {!feed.expiries.length && <option value="">—</option>}
            {feed.expiries.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
          </select>
        </label>
        <label className="field">Risk free rate %
          <input className="input num w-24" type="number" step="0.01" min="-10" max="100" value={rates[where]}
            onChange={(e) => { const v = Number(e.target.value); if (v >= -10 && v <= 100) setRates({ ...rates, [where]: v }); }} />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={fitAll} onChange={(e) => setFitAll(e.target.checked)} />Fit Heston to all shown expiries</label>
      </div>
      <p className="hint" role="status">
        {paused ? "Paused" : feed.status}
        {feed.chain && <> · prices <Seconds key={feed.chain.at} since={feed.chain.at} />s old</>}
        {at && <span className={fresh ? "" : " text-caution"}> · model run on prices <Seconds key={at} since={at} />s old{!fresh && " · comparisons suspended"}</span>}
        {feed.lag != null && ` · ICICI's books reach the desk ${feed.lag < 1 ? "under 1" : `about ${Math.round(feed.lag)}`}s after their time stamp`}
        {where === "india" && " · Default rate from the 16 Dec 2026 T-bill auction"}
      </p>
      {feed.error && <ErrorNote>{feed.error}{feed.login && <> <Link className="underline" href="/app/brokers">Open Brokers</Link></>}</ErrorNote>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data?.skipped.map((s) => <p key={s.expiry} className="hint text-caution">{s.expiry.slice(0, 10)}: {s.why}</p>)}

      {fromBars}

      {!slice ? fromBars ? <p className="panel hint">The readings from option prices appear once quotes arrive.</p> : <section className="panel space-y-2"><h3 className="font-semibold">{VIEWS[shown]}</h3><p className="text-sm text-dim">{ABOUT[shown]}</p><p className="hint">{shown === "Volatility" ? `The surface is drawn from live quotes, so there is nothing to show until they arrive.${where === "india" ? " Indian options quote from 9:15 to 15:30 IST on trading days." : ""}` : "It appears here once quotes arrive."}</p></section> : (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            <Kpi label="Implied forward" value={slice.forward < 100 ? num(slice.forward, slice.forward < 10 ? 5 : 2) : slice.forward.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} note={`${slice.forward_strikes} call-put pairs`} />
            <Kpi label="ATM IV" value={slice.atm_iv == null ? "—" : pct01(slice.atm_iv)} />
            <Kpi label="Days to expiry" value={num(slice.T * 365, 2)} />
            <Kpi label="Call imbalance" value={num(calls?.value)} note={`${calls?.strikes} strikes`} />
            <Kpi label="Put imbalance" value={num(puts?.value)} note={`${puts?.strikes} strikes`} />
          </div>
          {shown === "Pricing" && <>
            {actionable && <Verdict bad={false}>{chainLine(slice)}</Verdict>}
            <p className="hint">{curveTrust(slice).why} Select a strike for its Greeks and order book.</p>
            <p className="hint">Bid, ask, mid, open interest and imbalance move as {where === "india" ? "ICICI" : "Binance"} sends them. IV, Greeks, the fair price and the gap are recalculated every few seconds.</p>
            <ChainTable slice={quoted!} strike={picked?.strike ?? null} pick={setStrike} actionable={actionable} />
            {picked && <StrikeDetail row={picked} books={{ C: books("C"), P: books("P") }} />}
            <FitPanel analysis={data!} slice={slice} actionable={actionable} />
          </>}
          {shown === "Volatility" && <>
            {daySigma != null ? <Verdict bad={false}>{volLine(slice, daySigma)}</Verdict> : waiting}
            <section className="panel min-w-0 space-y-3">
              {grid ? <Matrix title="Implied volatility surface" grid={grid} xName="Strike" yName="Days" unit="%" solid={solid} start3d />
                : <p className="hint">A surface needs at least two shared strikes across two expiries. Try an earlier expiry.</p>}
              <Note>{surfaceNote(near!.slices)} Only expiries within {NEAR_DAYS} days are drawn, or the two nearest.</Note>
            </section>
            <section className="panel min-w-0 space-y-3"><Smile slice={slice} />
              <Note>{smileNote(slice)}</Note>
            </section>
          </>}
          {shown === "Positioning" && <Positioning slice={quoted!} since={where === "india" ? feed.closes?.last : undefined} />}
          {shown === "Depth" && <>
            <section className="panel min-w-0 space-y-3"><ImbalanceBars slice={quoted!} />
              <Note>{depthNote(calls?.value, puts?.value)}</Note>
              <label className="field w-40">Strike
                <select className="input num" value={picked?.strike ?? ""} onChange={(e) => setStrike(Number(e.target.value))}>
                  {slice.rows.map((r) => <option key={r.strike} value={r.strike}>{r.strike}</option>)}
                </select>
              </label>
            </section>
            {picked && <StrikeDetail row={picked} books={{ C: books("C"), P: books("P") }} />}
          </>}
          {shown === "Garch" && (daySigma != null && spot != null && close && feed.closes
            ? <MoveGauge symbol={symbol} now={spot} close={close} closeDay={feed.closes.last} priced={daySigma}
                history={sameExpiry ? sameExpiry.data.vol_to_expiry * Math.sqrt(sameExpiry.data.T / Math.max(sameExpiry.data.days_left, 1)) : null} />
            : null)}
          {shown === "Garch" && daySigma != null && spot != null && close && sameExpiry && <TomorrowSize fit={sameExpiry.data.garch} now={spot} close={close} />}
          {shown === "MonteCarlo" && (daySigma != null && spot != null && slice.atm_iv
            ? <>
              {feed.closes && <LivePaths closes={feed.closes.closes} now={spot} />}
              <LiveOdds now={spot} forward={slice.forward} daySigma={daySigma} expirySigma={slice.atm_iv * Math.sqrt(slice.T)} expiry={slice.expiry} step={Number.isFinite(step) ? step : 0} />
            </>
            : <p className="panel hint">The odds read from option prices need live option quotes, so they are blank while the market is shut.</p>)}
          {(shown === "Garch" || shown === "MonteCarlo") && <>
            {forecastError && <ErrorNote>{forecastError}</ErrorNote>}
            {sameExpiry && feed.closes
              ? <><p className="hint">Prices as they stood at {new Date(sameExpiry.at).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata" })} IST. These are redrawn once a minute, not with each price.</p>
                {shown === "Garch" ? <><GarchAgainstIv forecast={sameExpiry.data} slice={sameExpiry.input} yearDays={daysPerYear} /><Note>{garchNote(sameExpiry.data, sameExpiry.input.atm_iv)}</Note></>
                  : <ForecastPanel forecast={sameExpiry.data} slice={sameExpiry.input} yearDays={daysPerYear} closesNote={sameExpiry.closesNote} />}</>
              : !forecastError && <p className="panel hint">{feed.closes ? "Running the GARCH forecast…" : "Daily prices are unavailable. GARCH needs at least 251 closes."}</p>}
          </>}
          <Snapshot data={{ chain: analysis!.chain, analysis: data, forecast }} name="live-options" />
        </>
      )}
      {/* Outside the live quotes, so it is there after the close too. */}
      {shown === "Volatility" && where === "india" && <DayTable key={symbol} symbol={symbol} rate={rates.india} />}
    </div>
  );
}
