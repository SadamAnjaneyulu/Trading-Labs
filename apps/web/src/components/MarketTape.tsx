"use client";

import { useEffect, useMemo, useState } from "react";
import { demoFrames, depthStats, depthStudy, ivAxes, ivGrid, maxAge, parseRecording,
  type Frame, type Kind, type MarketResponse, type Source } from "@/lib/market";
import { num, pct01 } from "@/lib/format";
import { Matrix, Snapshot } from "./Plots";
import Link from "next/link";
import { GrowwHistory } from "./GrowwHistory";
import { ErrorNote, Kpi } from "./ui";

const time = (at: string) => at ? at.slice(0,10)+" "+at.slice(11,23)+" UTC" : "Undated snapshot";
const signed = (v: number, digits = 2) => (v > 0 ? "+" : "")+num(v,digits);

function Ladder({ frame, previous }: { frame: Frame; previous?: Frame }) {
  const stats = depthStats(frame);
  const change = previous && stats.mid-depthStats(previous).mid;
  const max = Math.max(stats.bids,stats.asks);
  function side(j: number) {
    let cumulative = 0;
    return frame.rows.map(row => {
      cumulative += row[j+1];
      return {price:row[j],qty:row[j+1],cumulative};
    });
  }
  const data = {bids:side(0),asks:side(2)};
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">
      <Kpi label="Displayed imbalance" value={pct01(stats.imbalance)} note={frame.rows.length+" levels per side"} />
      <Kpi label="Midpoint" value={num(stats.mid,4)} note={change == null ? "Between bid and ask" : signed(change,4)+" since prior sample"} />
      <Kpi label="Spread" value={num(stats.spread,4)} note={"Microprice "+num(stats.microprice,4)} />
    </div>
    <div className="table-wrap"><table className="table"><thead><tr>{["Cumulative bids","Bid size","Bid","Ask","Ask size","Cumulative asks"].map(k => <th key={k} className="text-right">{k}</th>)}</tr></thead>
      <tbody>{data.bids.map((b,i) => {
        const a=data.asks[i];
        return <tr key={i}>
          <td className="num" style={{background:`linear-gradient(to left,color-mix(in srgb,var(--color-bid) 18%,transparent) ${pct01(b.cumulative/max)},transparent 0)`}}>{b.cumulative}</td>
          <td className="num">{b.qty}</td><td className="num">{b.price}</td><td className="num">{a.price}</td><td className="num">{a.qty}</td>
          <td className="num" style={{background:`linear-gradient(to right,color-mix(in srgb,var(--color-ask) 18%,transparent) ${pct01(a.cumulative/max)},transparent 0)`}}>{a.cumulative}</td></tr>;
      })}</tbody></table></div>
    <p className="hint">Microprice weights each inside price by the opposite queue size. To investigate replenishment, match order events to actual trades at the same price.</p>
  </div>;
}

function Study({frames, index}: {frames: Frame[]; index: number}) {
  const {points,groups,median,skipped} = useMemo(() => depthStudy(frames.slice(0,index+1)),[frames,index]);
  return <section className="space-y-3">
    <div className="flex flex-wrap justify-between gap-2">
      <h3 className="font-medium">Did the midpoint follow the heavier side?</h3>
      <span className="hint">Through sample {index+1}</span>
    </div>
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-24 w-full bg-desk" role="img" aria-label="Bid and ask imbalance through the selected sample">
      <line x2="1000" y1="50" y2="50" className="stroke-line-strong" />
      {points.map(({imbalance:v},i) => <rect key={i} x={i*1000/frames.length} y={50-50*Math.max(v,0)}
        width={Math.max(.2,940/frames.length)} height={50*Math.abs(v)} className={v>0?"fill-bid":"fill-ask"} />)}
      <line x1={(index+.5)*1000/frames.length} x2={(index+.5)*1000/frames.length} y2={100} className="stroke-text" />
    </svg>
    <div className="flex flex-wrap gap-x-4 text-xs">
      <span className="text-bid">↑ More bid size</span><span className="text-ask">↓ More ask size</span>
      <span className="text-dim">One bar per observation</span>
    </div>
    <div className="table-wrap"><table className="table">
      <thead><tr><th>Imbalance</th><th className="text-right">Pairs</th><th className="text-right">Mean next midpoint change</th></tr></thead>
      <tbody>{groups.map((g,i) => <tr key={g.label}><td>{g.label} {["above +20%","±20%","below −20%"][i]}</td>
        <td className="num">{g.n}</td><td className="num">{g.n ? signed(g.total/g.n,5) : "—"}</td></tr>)}</tbody>
    </table></div>
    <p className="hint">Change in price units from each observation to the next. Median gap {median} ms.
      {" "}{skipped} gaps over three times the median or 60 seconds excluded.
      Repeated quotes can skew the average. This measures price movement before spread, fees and fill risk.</p>
  </section>;
}

function Surface({frames,index,live}: {frames: Frame[]; index: number; live: boolean}) {
  const axes = useMemo(() => ivAxes(frames),[frames]);
  const grid = useMemo(() => ivGrid(frames[index],axes),[frames,index,axes]);
  const prev = index ? ivGrid(frames[index-1],axes) : null;
  const changes = grid.z.flatMap((row,i) => row.flatMap((v,j) => {
    const old = prev?.z[i][j];
    return old == null || v == null ? [] : [{strike:grid.x[j],days:grid.y[i],diff:v-old}];
  })).sort((a,b) => Math.abs(b.diff)-Math.abs(a.diff));
  const change = changes[0];
  return <>
    <Matrix title="Implied volatility" grid={grid} xName="Strike" yName="Days" unit="%" domain={axes.domain} />
    <div className="space-y-2 border-t border-line pt-4">
      <h3 className="font-medium">What moved?</h3>
      <p className="hint">{change ? `Largest change since the previous sample · ${change.days} days · strike ${change.strike} · ${signed(change.diff)} IV points.` : "Two matching observations are required to compare changes."}
        {" "}{live ? "Scale covers recent observations." : "Scale is fixed across the recording."}</p>
      {grid.flags.length ? grid.flags.slice(0,5).map(f => <div className="num text-sm" key={f.days+"/"+f.strike}>
        {f.days} days · strike {f.strike} · {num(f.iv)}% IV · {signed(f.offset)} points vs neighbors
      </div>) : <p className="hint">No deviations of two IV points or more in complete strike triples.</p>}
      <p className="hint">Compare each strike with the straight line between adjacent strikes at the same expiry. Check bid/ask width, quote age, liquidity and scheduled events before treating a difference as an opportunity.</p>
    </div>
  </>;
}

function Tape({kind,frames,source,live=false}: {kind: Kind; frames: Frame[]; source: string; live?: boolean}) {
  const [cursor,setCursor] = useState(frames.length-1);
  const [playing,setPlaying] = useState(false);
  const [speed,setSpeed] = useState(2);
  const index = live ? frames.length-1 : Math.min(cursor,frames.length-1);
  const frame = frames[index];
  useEffect(() => {
    if (!playing) return;
    if (index >= frames.length-1) { setPlaying(false); return; }
    const timer = setTimeout(() => setCursor(index+1),1000/speed);
    return () => clearTimeout(timer);
  },[playing,index,frames.length,speed]);
  return <section className="panel min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-all text-sm font-medium">{source}</span>
      <span className="num text-xs text-dim">{time(frame.at)}</span>
    </div>
    {!live && frames.length > 1 && <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="btn btn-sm" onClick={() => { if (index === frames.length-1) setCursor(0); setPlaying(!playing); }}>
        {playing ? "Pause" : index === frames.length-1 ? "Replay" : "Play"}</button>
      <input type="range" min={0} max={frames.length-1} className="min-w-24 flex-1 accent-accent" value={index}
        aria-label="Observation" onChange={e => {setPlaying(false);setCursor(Number(e.target.value));}} />
      <span className="num text-xs">{index+1} / {frames.length}</span>
      <select aria-label="Playback speed" className="rounded border border-line bg-desk p-1 text-xs" value={speed} onChange={e => setSpeed(Number(e.target.value))}>
        {[1,2,5,10].map(n => <option key={n} value={n}>{n} samples/s</option>)}
      </select>
    </div>}
    {kind === "iv" ? <Surface frames={frames} index={index} live={live} /> : <>
      <Ladder frame={frame} previous={frames[index-1]} />
      {frames.length > 1 && <Study frames={frames} index={index} />}
    </>}
    <div className="flex flex-wrap gap-2">
      <Snapshot data={{kind,source,frame}} name={kind+"-snapshot"} />
      {live && <button className="btn btn-sm" onClick={() => {
        const csv = frames.flatMap(f => f.rows.map(row => [f.at,...row].join(","))).join("\n");
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([csv],{type:"text/csv"}));
        link.download = kind+"-recording.csv"; link.click(); setTimeout(() => URL.revokeObjectURL(link.href),1000);
      }}>Save {frames.length} samples as CSV</button>}
    </div>
  </section>;
}

function append(kind: Kind, history: Frame[], next: Frame) {
  const last = history.at(-1);
  if (last && next.at <= last.at) return history;
  if (!last || last.at.slice(0,10) !== next.at.slice(0,10) ||
      (kind === "depth" && last.rows.length !== next.rows.length)) return [next];
  const limit = kind === "depth" ? 300 : 20;
  const frames = [...history.slice(1-limit), next];
  if (kind === "iv") {
    try { ivAxes(frames); } catch { return [next]; }
  }
  return frames;
}

function Live({kind,admin}: {kind: Kind;admin:boolean}) {
  const [sources,setSources] = useState<Source[]>([]);
  const [choice,setChoice] = useState("");
  const [frames,setFrames] = useState<Frame[]>([]);
  const [error,setError] = useState("");
  const [ready,setReady] = useState(false);
  const [now,setNow] = useState(0);
  const key = (s: Source) => s.provider+"|"+s.symbol;
  const source = sources.find(s => key(s) === choice);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()),1000);
    return () => clearInterval(timer);
  },[]);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function poll() {
      try {
        const params = new URLSearchParams({kind});
        if (choice) {
          const [provider,...parts] = choice.split("|");
          params.set("provider",provider); params.set("symbol",parts.join("|"));
        }
        const res = await fetch("/api/v1/market?"+params,{cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
        if (!res.ok) throw Error(res.status === 401 ? "Sign in again to view the feed." : "Feed unavailable. Retrying…");
        const data: MarketResponse = await res.json();
        if (stopped) return;
        setSources(data.sources); setReady(true); setError(""); setNow(Date.now());
        const next = data.selected;
        if (next && (!choice || choice === key(next))) {
          if (!choice) setChoice(key(next));
          setFrames(history => append(kind,history,{at:next.at,rows:next.rows}));
        } else setFrames([]);
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "Feed unavailable. Retrying…");
      } finally {
        if (!stopped) timer = setTimeout(poll,5000);
      }
    }
    void poll();
    return () => {stopped=true;clearTimeout(timer);controller.abort();};
  },[kind,choice]);
  const age = frames.length ? now-Date.parse(frames.at(-1)!.at) : null;
  return <>
    <div className="panel space-y-3">
      {sources.length > 0 && <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Feed instrument" className="input max-w-sm" value={choice} onChange={e => {
          setChoice(e.target.value); setFrames([]); setReady(false);
        }}>
          {!source && <option value="">Choose an instrument</option>}
          {sources.map(s => <option key={key(s)} value={key(s)}>{s.provider} {s.symbol}</option>)}
        </select>
        {age != null && <span className={error || age < -2000 || age > maxAge(kind) ? "text-caution" : "text-gain"}>
          {error ? "Disconnected" : age < -2000 ? "Check device clock" : age > maxAge(kind) ? "Stale" : "Receiving"} · {Math.max(0,Math.floor(age/1000))}s old
        </span>}
      </div>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {!error && !frames.length && <h3 className="font-medium">{ready ? "Waiting for a feed" : "Checking for a feed…"}</h3>}
      <p className="hint">{kind === "iv" ? "Groww option chains · one underlying and option side" : "Groww, Zerodha or ICICI Direct · paired depth snapshots"}. Checks every 5 seconds.
        {admin && <>{" "}<Link className="underline" href="/app/groww">Connect Groww and record to storage</Link></>}</p>
      {ready && !source && <p className="hint">To try the charts without a feed, select Historical replay and then Try sample replay.</p>}
      {source && <p className="hint">{source.clock === "exchange" ? "Exchange timestamp." : "Collector time. Individual quotes may be older."} Groww cloud recordings appear under Historical replay.</p>}
    </div>
    {source && frames.length > 0 && <Tape kind={kind} frames={frames} source={source.provider+" "+source.symbol} live />}
  </>;
}

function Recording({kind,admin}: {kind: Kind;admin:boolean}) {
  const [tape,setTape] = useState<{name:string;frames:Frame[];key:number}>();
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const [raw,setRaw] = useState("");
  function read(text: string, name: string) {
    setError("");
    try { setTape({frames:parseRecording(kind,text),name,key:Date.now()}); }
    catch (e) { setTape(undefined); setError(e instanceof Error ? e.message : "Check the file."); }
  }
  return <>
    {admin && <GrowwHistory kind={kind} read={read} />}
    {tape && <Tape key={tape.key} kind={kind} frames={tape.frames} source={tape.name} />}
    {error && <ErrorNote>{error}</ErrorNote>}
    <div className="panel space-y-3">
      <h3 className="font-medium">{kind === "iv" ? "Which strikes repriced?" : "What happened after liquidity shifted?"}</h3>
      <p className="hint">{kind === "iv" ? "Use one underlying and option side. Each timestamp needs at least two expiries and two strikes. Enter 20 for 20% IV." :
        "Replay one instrument and session. Include the same number of levels at each observation, starting at the inside market."}</p>
      <div className="flex flex-wrap gap-3">
        <label className="field grow">Session CSV · up to 8 MB
          <input className="input" type="file" accept=".csv,.tsv,.txt" disabled={loading} onChange={async e => {
            const file = e.target.files?.[0]; if (!file) return;
            e.target.value=""; setLoading(true);
            try {
              if (file.size > 8_000_000) throw Error("Choose a file up to 8 MB.");
              read(await file.text(),file.name);
            } catch (e) { setTape(undefined); setError(e instanceof Error ? e.message : "Cannot read file."); }
            finally { setLoading(false); }
          }} />
        </label>
        <button className="btn self-end" disabled={loading} onClick={() => {
          setError(""); setTape({name:"Synthetic example",frames:demoFrames(kind),key:Date.now()});
        }}>Try sample replay</button>
      </div>
      <details>
        <summary className="cursor-pointer text-sm text-dim">CSV format and paste options</summary>
        <p className="hint my-2">Start each row with an ISO timestamp such as 2025-01-06T04:00:00Z, followed by {kind === "iv" ? "days to expiry, strike, annual IV (%)" : "bid price, bid size, ask price, ask size"}. Repeat the time for all rows in a snapshot. Omit times for a single snapshot. Files stay in this browser.</p>
        <textarea aria-label="Market rows" className="input num" rows={4} value={raw} maxLength={8000000} onChange={e=>setRaw(e.target.value)} />
        <button className="btn btn-sm" disabled={loading || !raw.trim()} onClick={() => read(raw,"Pasted data")}>Inspect rows</button>
      </details>
    </div>
  </>;
}

export function MarketTape({kind,admin=false,history=false}: {kind: Kind;admin?:boolean;history?:boolean}) {
  const [live,setLive] = useState(!history);
  return <>
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-[13.5px] font-semibold text-dim">Source</span>
      <div className="seg-group" role="group" aria-label="Source">
        {["Live feed","Historical replay"].map((label,i) => <button key={label} type="button" className={`seg-btn ${live === !i ? "seg-btn-on" : ""}`}
          aria-pressed={live === !i} onClick={() => setLive(!i)}>{label}</button>)}
      </div>
    </div>
    {live ? <Live kind={kind} admin={admin} /> : <Recording kind={kind} admin={admin} />}
  </>;
}
