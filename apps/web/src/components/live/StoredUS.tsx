"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { marketCoverage } from "@/app/actions";
import { usEquities, usFutures } from "@/lib/live/session";
import type { LakeSeries } from "@/lib/engine";
import { NextSession } from "./NextSession";
import { SessionPanel } from "./SessionPanel";

/** The stored US one minute series of one kind, "future" or "cash". */
function useStored(product: string) {
  const [list, set] = useState<LakeSeries[]>([]);
  const [status, setStatus] = useState("Checking stored US series…");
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
  return {list, status};
}

function Series({list, index, select}: {list: LakeSeries[]; index: number; select: (i: number) => void}) {
  return <label className="field">Stored series<select className="input" value={index} onChange={e => select(+e.target.value)}>
    {list.map((s,i) => <option key={i} value={i}>{s.symbol} · {s.market}</option>)}
  </select></label>;
}

const Missing = ({status}: {status: string}) => <p className="hint">{status} <Link className="underline" href="/app/data">Open Data</Link></p>;

/** Stored US one minute bars. There is no live US feed. */
export function StoredUS({product}: {product: string}) {
  const {list, status} = useStored(product);
  const [index, select] = useState(0);
  const [date, setDate] = useState("");
  const row = list[index];
  if (!row) return <Missing status={status}/>;
  const day = date || row.last.slice(0,10);
  const query = new URLSearchParams({venue: "us", product, market: row.market, symbol: row.symbol, date: day}).toString();
  return <>
    <div className="flex flex-wrap items-end gap-3">
      <Series list={list} index={index} select={i => {select(i); setDate("");}}/>
      <label className="field">Session date<input className="input" type="date" value={day} onChange={e => setDate(e.target.value)}/></label>
      <span className="hint pb-2">Regular hours · 09:30–16:00 ET · stored data only</span>
    </div>
    <SessionPanel key={query} venue="us" query={query} profile="" name={row.symbol} paused={false}/>
  </>;
}

/** Pick a stored US series, then draw what `children` makes of it. */
export function StoredSeries({product, children}: {product: string; children: (row: LakeSeries) => React.ReactNode}) {
  const {list, status} = useStored(product);
  const [index, select] = useState(0);
  const row = list[index];
  if (!row) return <Missing status={status}/>;
  return <>
    <Series list={list} index={index} select={select}/>
    {children(row)}
  </>;
}

/** The next session of a stored US series. */
export const StoredNext = ({product}: {product: string}) => <StoredSeries product={product}>
  {row => <NextSession key={`${row.market}:${row.symbol}`} market={row.market} symbol={row.symbol} name={row.symbol} india={false}/>}
</StoredSeries>;
