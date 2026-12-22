"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Analysis, AnalyzedSlice, Chain, Forecast, ForecastRequest, HestonParams } from "@/lib/live/types";
import { smileNote, surfaceNote } from "@/lib/live/session";
import { atTheMoney, modelTrust, sideImbalance, surface } from "@/lib/live/view";
import { num, pct01 } from "@/lib/format";
import { Matrix, Snapshot } from "../Plots";
import { ErrorNote, Kpi } from "../ui";
import { useCryptoFeed, useIndiaFeed, type Feed } from "./feeds";
import { ChainTable, ForecastPanel, HestonPanel, ImbalanceBars, Smile, StrikeDetail } from "./Panels";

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
          });
          if (stopped) return;
          setAnalysis({ data, chain });
          setError("");
          const slice = data.slices.find((s) => s.expiry === expiry);
          warm = slice && modelTrust(data, slice).ok ? data.heston?.params : undefined;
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

export function LiveOptions({where, symbol, paused}: {where: "india" | "crypto"; symbol: string; paused: boolean}) {
  const [tab, setTab] = useState("Pricing");
  const [expiry, setExpiry] = useState("");
  const [rates, setRates] = useState({ india: INDIA_RATE, crypto: 0 });
  const [fitAll, setFitAll] = useState(false);
  const [strike, setStrike] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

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
  const slice = data?.slices.find((s) => s.expiry === feed.expiry);
  const atm = slice && atTheMoney(slice);
  const picked = slice?.rows.find((r) => r.strike === strike) ?? atm;
  const books = (right: "C" | "P") => analysis?.chain.slices.find((s) => s.expiry === slice?.expiry)?.quotes
    .find((q) => q.strike === picked?.strike && q.right === right)?.depth;
  const age = analysis ? Math.max(0, Math.floor((now - Date.parse(analysis.chain.at)) / 1000)) : null;
  const calls = slice && sideImbalance(slice, "call"), puts = slice && sideImbalance(slice, "put");
  const grid = data && surface(data);
  const fresh = !paused && !feed.error && !error && !feed.disconnected && age != null && age < 30;
  const actionable = !!(fresh && data && slice && modelTrust(data, slice).ok);

  if (feed.login && !slice) return <p className="hint">ICICI options require a current Breeze login. <Link className="underline" href="/app/brokers">Open Brokers</Link></p>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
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
        {age != null && <span className={fresh ? "" : " text-caution"}> · snapshot {age}s old{!fresh && " · comparisons suspended"}</span>}
        {where === "india" && " · Default rate from the 16 Dec 2026 T-bill auction"}
      </p>
      {feed.error && <ErrorNote>{feed.error}{feed.login && <> <Link className="underline" href="/app/brokers">Open Brokers</Link></>}</ErrorNote>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data?.skipped.map((s) => <p key={s.expiry} className="hint text-caution">{s.expiry.slice(0, 10)}: {s.why}</p>)}

      {!slice ? <p className="panel hint">The chain, smile, Greeks and models appear here once quotes arrive.</p> : (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            <Kpi label="Implied forward" value={num(slice.forward, slice.forward < 10 ? 5 : 2)} note={`${slice.forward_strikes} call-put pairs`} />
            <Kpi label="ATM IV" value={slice.atm_iv == null ? "—" : pct01(slice.atm_iv)} />
            <Kpi label="Days to expiry" value={num(slice.T * 365, 2)} />
            <Kpi label="Call imbalance" value={num(calls?.value)} note={`${calls?.strikes} strikes`} />
            <Kpi label="Put imbalance" value={num(puts?.value)} note={`${puts?.strikes} strikes`} />
          </div>
          <div className="flex flex-wrap gap-1">
            {["Pricing","Volatility","Depth","Forecast"].map(t => <button key={t} type="button" className={tab === t ? "btn" : "btn-ghost"}
              aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}
          </div>
          {tab === "Pricing" && <>
            <p className="hint">{modelTrust(data!,slice).why} Select a strike for its Greeks and order book.</p>
            <ChainTable slice={slice} strike={picked?.strike ?? null} pick={setStrike} actionable={actionable} />
            {picked && <StrikeDetail row={picked} books={{ C: books("C"), P: books("P") }} />}
            <HestonPanel analysis={data!} slice={slice} actionable={actionable} />
          </>}
          {tab === "Volatility" && <>
            <section className="panel min-w-0 space-y-3">
              {grid ? <Matrix title="Implied volatility surface" grid={grid} xName="Strike" yName="Days" unit="%" />
                : <p className="hint">A surface needs at least two shared strikes across two expiries. Try an earlier expiry.</p>}
              <p className="border-l-2 border-sky-400 pl-3 text-sm">{surfaceNote(data!.slices)}</p>
            </section>
            <section className="panel min-w-0 space-y-3"><Smile slice={slice} />
              <p className="border-l-2 border-sky-400 pl-3 text-sm">{smileNote(slice)}</p>
            </section>
          </>}
          {tab === "Depth" && <section className="panel min-w-0 space-y-3"><ImbalanceBars slice={slice} />
            <p className="hint">Positive bars mean more visible size on bids. Orders can be cancelled, and a snapshot cannot identify hidden orders.</p>
          </section>}
          {tab === "Forecast" && <>
            {forecastError && <ErrorNote>{forecastError}</ErrorNote>}
            {forecast && forecast.expiry === slice.expiry && feed.closes
              ? <><p className="hint">Expiry scenarios · snapshot {forecast.at} · market prices and option sides fixed at that time</p>
                <ForecastPanel forecast={forecast.data} slice={forecast.input} yearDays={where === "india" ? 252 : 365} closesNote={forecast.closesNote} /></>
              : !forecastError && <p className="panel hint">{feed.closes ? "Running the GARCH forecast…" : "Daily prices are unavailable. GARCH needs at least 251 closes."}</p>}
          </>}
          <Snapshot data={{ chain: analysis!.chain, analysis: data, forecast }} name="live-options" />
        </>
      )}
    </div>
  );
}
