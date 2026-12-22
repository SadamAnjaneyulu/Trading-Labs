"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { marketCoverage } from "@/app/actions";
import { usEquities, usFutures } from "@/lib/live/session";
import type { LakeSeries } from "@/lib/engine";
import { SessionPanel } from "./SessionPanel";

/** Stored US one minute bars, "future" or "cash". There is no live US feed. */
export function StoredUS({product}: {product: string}) {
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
