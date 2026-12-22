"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Analysis, Chain, Forecast, ForecastRequest, HestonParams } from "@/lib/live/types";
import { atTheMoney, sideImbalance, surface } from "@/lib/live/view";
import { num, pct01 } from "@/lib/format";
import { Matrix, Snapshot } from "../Plots";
import { ErrorNote, Kpi } from "../ui";
import { useCryptoFeed, useIndiaFeed, type Feed } from "./feeds";
import { ChainTable, ForecastPanel, HestonPanel, ImbalanceBars, Smile, StrikeDetail } from "./Panels";

const ANALYZE_EVERY_MS = 3_000;
const FORECAST_EVERY_MS = 60_000;
// ICICI's own short codes.
const INDIA = [["NIFTY", "Nifty 50"], ["CNXBAN", "Bank Nifty"], ["BSESEN", "Sensex"], ["NIFFIN", "Fin Nifty"]] as const;
const CRYPTO = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"];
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
  const [forecast, setForecast] = useState<{ data: Forecast; expiry: string } | null>(null);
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
      if (chain && chain !== sent && chain.slices.length) {
        sent = chain;
        try {
          const data = await post<Analysis>("/api/live/analyze", {
            now: chain.at, rate: rate / 100, slices: chain.slices, heston: true, start: warm,
            fit: fitAll ? undefined : [expiry],
          });
          if (stopped) return;
          warm = data.heston?.params;
          setAnalysis({ data, chain });
          setError("");
          const slice = data.slices.find((s) => s.expiry === expiry);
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
              .then((f) => { if (!stopped) { setForecast({ data: f, expiry }); setForecastError(""); } })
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

export function LiveOptions() {
  const [where, setWhere] = useState<"india" | "crypto">("india");
  const [code, setCode] = useState("NIFTY");
  const [base, setBase] = useState("BTC");
  const [expiry, setExpiry] = useState("");
  const [rates, setRates] = useState({ india: INDIA_RATE, crypto: 0 });
  const [fitAll, setFitAll] = useState(false);
  const [paused, setPaused] = useState(false);
  const [strike, setStrike] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const india = useIndiaFeed(!paused && where === "india", code, expiry.slice(0, 10));
  const crypto = useCryptoFeed(!paused && where === "crypto", base, expiry);
  const live = where === "india" ? india : crypto;
  // Pausing closes the feed; the last picture stays on screen.
  const held = useRef(live);
  if (!paused) held.current = live;
  const feed = held.current;
  const key = `${where}/${where === "india" ? code : base}/${expiry}`;
  const { analysis, forecast, error, forecastError } = useAnalysis(feed, rates[where], fitAll, where === "india" ? 252 : 365, key);

  const reset = () => { setExpiry(""); setStrike(null); setPaused(false); };
  const data = analysis?.data;
  const slice = data?.slices.find((s) => s.expiry === feed.expiry) ?? data?.slices[0];
  const atm = slice && atTheMoney(slice);
  const picked = slice?.rows.find((r) => r.strike === strike) ?? atm;
  const books = (right: "C" | "P") => analysis?.chain.slices.find((s) => s.expiry === slice?.expiry)?.quotes
    .find((q) => q.strike === picked?.strike && q.right === right)?.depth;
  const age = analysis ? Math.max(0, Math.floor((now - Date.parse(analysis.chain.at)) / 1000)) : null;
  const calls = slice && sideImbalance(slice, "call"), puts = slice && sideImbalance(slice, "put");
  const grid = data && surface(data);

  return (
    <div className="space-y-4">
      <div className="panel flex min-w-0 flex-wrap items-end gap-4">
        <div className="flex gap-1">
          {([["india", "India · ICICI Breeze"], ["crypto", "Crypto · Binance"]] as const).map(([v, label]) => (
            <button key={v} type="button" className={where === v ? "btn" : "btn-ghost"} aria-pressed={where === v} onClick={() => { setWhere(v); reset(); }}>{label}</button>
          ))}
        </div>
        <label className="field">Underlying
          <select className="input" value={where === "india" ? code : base} onChange={(e) => { (where === "india" ? setCode : setBase)(e.target.value); reset(); }}>
            {where === "india" ? INDIA.map(([v, label]) => <option key={v} value={v}>{label}</option>) : CRYPTO.map((v) => <option key={v}>{v}</option>)}
          </select>
        </label>
        <label className="field">Expiry
          <select className="input num" value={expiry || feed.expiry} onChange={(e) => { setExpiry(e.target.value); setStrike(null); setPaused(false); }} disabled={!feed.expiries.length}>
            {!feed.expiries.length && <option value="">—</option>}
            {feed.expiries.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
          </select>
        </label>
        <label className="field">Risk free rate %
          <input className="input num w-24" type="number" step="0.01" min="-10" max="100" value={rates[where]}
            onChange={(e) => { const v = Number(e.target.value); if (v >= -10 && v <= 100) setRates({ ...rates, [where]: v }); }} />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={fitAll} onChange={(e) => setFitAll(e.target.checked)} />Fit Heston to all shown expiries</label>
        <button type="button" className="btn btn-sm ml-auto" aria-pressed={paused} onClick={() => setPaused(!paused)}>{paused ? "Resume" : "Pause"}</button>
      </div>

      <p className="hint" role="status">
        {paused ? "Paused. " : ""}{feed.status}
        {age != null && <span className={age > 30 ? " text-caution" : ""}> · numbers are {age}s old</span>}
        {where === "india" && " · India rate is the 91 day T-bill cut off of 16 December 2026."}
      </p>
      {feed.error && <ErrorNote>{feed.error}{feed.login && <> <Link className="underline" href="/app/brokers">Open Brokers</Link></>}</ErrorNote>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data?.skipped.map((s) => <p key={s.expiry} className="hint text-caution">{s.expiry.slice(0, 10)}: {s.why}</p>)}

      {!slice ? <p className="panel hint">The chain, smile, Greeks and models appear here once quotes arrive.</p> : (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Kpi label="Implied forward" value={num(slice.forward)} note={`from ${slice.forward_strikes} call put pairs`} />
            <Kpi label="ATM IV" value={slice.atm_iv == null ? "n/a" : pct01(slice.atm_iv)} />
            <Kpi label="Days to expiry" value={num(slice.T * 365, 2)} />
            <Kpi label="Call book imbalance" value={num(calls?.value)} note={`${calls?.strikes} strikes, + is bid heavy`} />
            <Kpi label="Put book imbalance" value={num(puts?.value)} note={`${puts?.strikes} strikes`} />
          </div>
          <ChainTable slice={slice} strike={picked?.strike ?? null} pick={setStrike} />
          {picked && <StrikeDetail row={picked} books={{ C: books("C"), P: books("P") }} />}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="panel min-w-0"><Smile slice={slice} /></section>
            <section className="panel min-w-0"><ImbalanceBars slice={slice} /></section>
          </div>
          {grid && <section className="panel min-w-0"><Matrix title="Implied volatility surface" grid={grid} xName="Strike" yName="Days" unit="%" /></section>}
          <HestonPanel analysis={data!} slice={slice} />
          {forecast && forecast.expiry === slice.expiry && feed.closes
            ? <ForecastPanel forecast={forecast.data} slice={slice} yearDays={where === "india" ? 252 : 365} closesNote={`${feed.closes.source} from ${feed.closes.first} to ${feed.closes.last}`} />
            : <p className="panel hint">{forecastError || (feed.closes ? "Running the GARCH forecast…" : "The GARCH forecast needs daily prices, and none were received.")}</p>}
          <Snapshot data={{ chain: analysis!.chain, analysis: data, forecast: forecast?.data }} name="live-options" />
        </>
      )}
    </div>
  );
}
