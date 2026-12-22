"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { marketCoverage } from "@/app/actions";
import { BINANCE_ASSETS } from "@/lib/live/binanceOptions";
import { bseCodes, indices, usEquities, usFutures, type Venue } from "@/lib/live/session";
import type { LakeSeries } from "@/lib/engine";
import { SessionPanel } from "./SessionPanel";
import { LiveOptions } from "./LiveOptions";

const venues = [["india","India"],["crypto","Crypto"],["us","US · stored"]] as const;
const products = {
  india: [["options","Index options"],["cash","Index"],["future","Index futures"],["stock","Stocks"]],
  crypto: [["options","Options"],["spot","Spot"],["perp","Perpetuals"],["future","Dated futures"]],
  us: [["future","Futures"],["cash","Equities"]],
};
const stocks = [["RELIND","Reliance"],["TCS","TCS"],["HDFBAN","HDFC Bank"],["INFTEC","Infosys"],["ICIBAN","ICICI Bank"],["STABAN","SBI"]];
const cryptoNames = ["Bitcoin", "Ethereum", "Solana", "BNB", "XRP", "Dogecoin"];
function StoredUS({product}: {product: string}) {
  const [list, set] = useState<LakeSeries[]>([]);
  const [status, setStatus] = useState("Checking stored US series…");
  const [index, select] = useState(0);
  const [date, setDate] = useState("");
  useEffect(() => {
    let stopped = false;
    marketCoverage().then(r => {
      if (stopped) return;
      const markets = product === "future" ? usFutures : usEquities;
      if (r.ok) set(r.data.filter(s => markets.includes(s.market) && s.timeframe === "1m"));
      setStatus(r.ok ? (product === "future" ? "Import 1m futures such as NQ, ES or YM under cme or cbot." : "Import 1m equities under nasdaq or nyse.") : r.error);
    }).catch(() => { if (!stopped) setStatus("Could not read stored series."); });
    return () => { stopped = true; };
  }, [product]);
  const row = list[index];
  if (!row) return <p className="hint">{status} <Link className="underline" href="/app/data">Open Data</Link></p>;
  const day = date || row.last.slice(0,10);
  const query = new URLSearchParams({venue: "us", product, market: row.market, symbol: row.symbol, date: day}).toString();
  return <>
    <div className="flex flex-wrap items-end gap-3">
      <label className="field">Stored series<select className="input" value={index} onChange={e => {select(+e.target.value); setDate("");}}>
        {list.map((s,i) => <option key={i} value={i}>{s.symbol} · {s.market}</option>)}
      </select></label>
      <label className="field">Session date<input className="input" type="date" value={day} onChange={e => setDate(e.target.value)}/></label>
      <span className="hint pb-2">Regular hours · 09:30–16:00 ET · stored data only</span>
    </div>
    <SessionPanel key={query} venue="us" query={query} profile="" name={row.symbol} paused={false}/>
  </>;
}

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
  const india = venue === "india", stock = product === "stock", options = product === "options";
  const choices: readonly (readonly string[])[] = india ? stock ? stocks : indices : BINANCE_ASSETS.map((s,i) => [s, s+" · "+cryptoNames[i]]);
  const name = choices.find(([v]) => v === symbol)?.[1] ?? symbol;
  function change(next: Venue, type: string) {
    setVenue(next); setProduct(type); setExpiry(""); pause(false); setCustom("");
    if (next !== venue || stock !== (type === "stock")) select(next === "crypto" ? "BTC" : type === "stock" ? stocks[0][0] : "NIFTY");
  }
  const params = new URLSearchParams({venue, product: options ? (india ? "cash" : "spot") : stock ? "cash" : product, symbol});
  if (product === "future") params.set("expiry", expiry);
  const query = params.toString();
  const index = indices.find(([v]) => v === symbol);
  const cashSymbol = new Map([["RELIND","RELIANCE"],["TCS","TCS"],["HDFBAN","HDFCBANK"],["INFTEC","INFY"],["ICIBAN","ICICIBANK"],["STABAN","SBIN"]]).get(symbol);
  const profile = product === "future" ? "" : stock ? cashSymbol ? new URLSearchParams({market:"nse",symbol:cashSymbol}).toString() : "" : india
    ? index ? new URLSearchParams({market: bseCodes.has(symbol) ? "bse" : "nse", symbol: index[2]}).toString() : ""
    : new URLSearchParams({market: product === "perp" ? "binance-perp" : "binance", symbol: symbol+"USDT"}).toString();
  return <div className="min-w-0 space-y-4">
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
    {venue === "us" ? <StoredUS key={product} product={product}/> : product === "future" && !expiry
      ? <p className="hint">{contracts.error || "Checking listed futures…"}</p>
      : <>
        <SessionPanel key={query} venue={venue} paused={paused} query={query} profile={profile} name={name + (venue === "crypto" ? product === "future" ? " · USD" : product === "perp" ? " · USDT perp" : " · USDT spot" : "")}/>
        {options && <LiveOptions key={venue+symbol} where={venue} symbol={symbol} paused={paused}/>}
      </>}
  </div>;
}
