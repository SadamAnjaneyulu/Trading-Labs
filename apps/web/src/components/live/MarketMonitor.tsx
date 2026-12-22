"use client";

import { useEffect, useState } from "react";
import { instruments, products, sessionInput, stocks, venues, type Venue } from "@/lib/live/session";
import { VIEWS, type View } from "@/lib/live/view";
import { SessionPanel } from "./SessionPanel";
import { LiveOptions } from "./LiveOptions";
import { StoredUS } from "./StoredUS";

export function MarketMonitor() {
  const [venue, setVenue] = useState<Venue>("india");
  const [product, setProduct] = useState("options");
  const [symbol, select] = useState("NIFTY");
  const [expiry, setExpiry] = useState("");
  const [contracts, setContracts] = useState<{dates: string[]; error?: string}>({dates: []});
  useEffect(() => {
    if (product !== "future" || venue === "us") return;
    const ctrl = new AbortController();
    setContracts({dates: []});
    fetch("/api/live/futures?" + new URLSearchParams({venue, symbol}), {signal: ctrl.signal})
      .then(r => r.json()).then(result => {
        if (ctrl.signal.aborted) return;
        setContracts({dates: result.dates ?? [], error: result.error});
        setExpiry(result.dates?.[0] ?? "");
      }).catch(() => {
        if (!ctrl.signal.aborted) setContracts({dates: [], error: "Could not read the contract list."});
      });
    return () => ctrl.abort();
  }, [product, venue, symbol]);
  const [paused, pause] = useState(false);
  const [custom, setCustom] = useState("");
  const [view, show] = useState<View>("Day");
  const india = venue === "india", stock = product === "stock", options = product === "options";
  const choices = venue === "us" ? [] : instruments(venue, product);
  function change(next: Venue, type: string) {
    setVenue(next); setProduct(type); setExpiry(""); pause(false); setCustom("");
    if (type !== "options") show("Day");
    if (next !== venue || stock !== (type === "stock")) select(next === "crypto" ? "BTC" : type === "stock" ? stocks[0][0] : "NIFTY");
  }
  const input = venue === "us" ? null : sessionInput(venue, product, symbol, expiry);
  function open(next: View) {
    // Every view but the day view reads an option chain.
    if (next !== "Day" && !options) change(venue, "options");
    show(next);
  }
  return <div className="min-w-0 space-y-4">
    {venue !== "us" && <div className="flex flex-wrap gap-1 border-b border-line pb-2" role="group" aria-label="View">
      {(Object.keys(VIEWS) as View[]).map(v => <button key={v} type="button" aria-pressed={view === v} className={view === v ? "btn" : "btn-ghost"} onClick={() => open(v)}>{VIEWS[v]}</button>)}
    </div>}
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      <div className="flex gap-0.5 rounded border border-line bg-desk p-0.5" aria-label="Market" role="group">
        {venues.map(([v,label]) => <button key={v} type="button" aria-pressed={venue === v} className={venue === v ? "btn btn-sm" : "btn-ghost btn-sm"}
          onClick={() => { if (venue !== v) change(v, products[v][0][0]); }}>{label}</button>)}
      </div>
      <label className="field">Product<select aria-label="Product" className="input" value={product} onChange={e => change(venue,e.target.value)}>
        {products[venue].map(([v,label]) => <option key={v} value={v}>{label}</option>)}
      </select></label>
      {venue !== "us" && <>
        <label className="field">Instrument<select className="input" value={symbol} aria-label="Instrument" onChange={e => {select(e.target.value); setExpiry(""); pause(false);}}>
          {choices.map(([v,label]) => <option key={v} value={v}>{label}</option>)}
          {stock && !stocks.some(([v]) => v === symbol) && <option>{symbol}</option>}
        </select></label>
        {stock && <form className="flex items-end gap-1" onSubmit={e => {e.preventDefault(); select(custom); pause(false);}}>
          <label className="field">Other ICICI short code<input className="input w-36" required pattern="[A-Z0-9&amp;\-]{2,20}" value={custom} onChange={e => setCustom(e.target.value.toUpperCase())}/></label>
          <button type="submit" className="btn">Load</button>
        </form>}
        {product === "future" && <label className="field">Listed expiry<select className="input" value={expiry} disabled={!contracts.dates.length} onChange={e => {setExpiry(e.target.value); pause(false);}}>
          {!contracts.dates.length && <option value="">—</option>}
          {contracts.dates.map(d => <option key={d}>{d}</option>)}
        </select></label>}
        <button className="btn ml-auto" aria-pressed={paused} onClick={() => pause(!paused)}>{paused ? "Resume" : "Pause"}</button>
      </>}
    </div>
    {venue === "us" ? <><p className="hint">US markets show stored price bars only. There is no US option chain here, so no volatility surface or simulations.</p><StoredUS key={product} product={product}/></> : product === "future" && !expiry
      ? <p className="hint">{contracts.error || "Checking listed futures…"}</p>
      : <>
        {input && <div hidden={options && view !== "Day"}>
          <SessionPanel key={input.query} venue={venue} paused={paused} {...input}/>
        </div>}
        {options && <LiveOptions key={venue+symbol} where={venue} symbol={symbol} paused={paused} view={view}/>}
        {!options && view === "Day" && <p className="hint">{stock ? "Stock options are not covered. " : ""}The day’s range from option prices shows when Product is set to options.</p>}
      </>}
  </div>;
}
