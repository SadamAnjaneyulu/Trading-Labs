"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { type GrowwRecording } from "@/lib/growwTypes";
import { type Kind } from "@/lib/market";
import { ErrorNote } from "./ui";

const path="/api/groww/recordings";
const clock=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",timeStyle:"medium",hour12:false});

export function GrowwHistory({kind,read}:{kind:Kind;read:(text:string,name:string)=>void}) {
  const [date,setDate]=useState("");
  const [parts,setParts]=useState<GrowwRecording[]>([]);
  const [selected,setSelected]=useState("");
  const [symbol,setSymbol]=useState("");
  const [error,setError]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(true);
  const [progress,setProgress]=useState("");
  const busy=!!progress;
  const download=useRef<AbortController|null>(null);
  useEffect(()=>()=>download.current?.abort(),[]);
  useEffect(()=>{setDate(new Date(Date.now()+330*60000).toISOString().slice(0,10));},[]);
  useEffect(()=>{
    if(!date) return;
    const ctrl=new AbortController();
    setLoading(true);setParts([]);setError("");setSelected("");setSymbol("");
    fetch(path+"?"+new URLSearchParams({date,kind}),{signal:ctrl.signal,cache:"no-store"})
      .then(async r=>{
        if(!r.ok) throw Error();
        const data=await r.json();
        if (!ctrl.signal.aborted) setParts(data.parts);
      }).catch(()=>{if(!ctrl.signal.aborted) setError("Could not list recordings. Refresh to try again.");})
      .finally(()=>{if(!ctrl.signal.aborted) setLoading(false);});
    return ()=>ctrl.abort();
  },[date,kind,refresh]);
  const symbols=[...new Set(parts.map(p=>p.symbol))];
  const stream=symbol || symbols[0];
  const slices=useMemo(()=>parts.filter(p=>p.symbol===stream),[parts,stream]);
  const part=slices.find(p=>p.id===selected) ?? slices[0];
  const link=(p:GrowwRecording)=>path+"?id="+encodeURIComponent(p.id);
  // A whole IV day can exceed the replay parser's 100k row limit. Start with
  // the chosen batch and include up to 30 minutes leading up to its end.
  const windowParts=useMemo(()=>{
    if (!part) return [];
    const end=Date.parse(part.last);
    const clips=[];
    let samples=0;
    for(const clip of slices) {
      if (Date.parse(clip.last)>end) continue;
      samples+=clip.samples;
      if (clip.clock!==part.clock || (kind==="iv" && (Date.parse(clip.first)<end-1800000 || samples>400))) break;
      clips.push(clip);
    }
    return clips.reverse();
  },[part,slices,kind]);
  async function load(clips:GrowwRecording[]) {
    const controller=new AbortController();
    download.current=controller;
    const signal=controller.signal;
    setProgress("Loading…");setError("");
    try {
      let csv="";
      for (let i=0;i<clips.length;i+=4) {
        const group=await Promise.all(clips.slice(i,i+4).map(async clip=>{
          const r=await fetch(link(clip),{cache:"no-store",signal});
          if (!r.ok) throw Error("Could not verify this recording. Try again.");
          return r.text();
        }));
        if(signal.aborted) return;
        csv+=group.join("");
        if (csv.length>8_000_000) throw Error("This window exceeds 8 MB. Select a shorter recording.");
        setProgress("Loading "+Math.min(i+4,clips.length)+" / "+clips.length);
      }
      const from=clock.format(new Date(clips[0].first)), to=clock.format(new Date(part.last));
      read(csv,"Groww · "+stream+" · "+date+" · "+from+" – "+to+" IST · "+(part.clock==="exchange"?"Exchange time":"Collector time"));
    } catch(e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : "Could not open this recording.");
    } finally {
      controller.abort();
      setProgress("");
    }
  }
  return <fieldset className="panel space-y-3" disabled={busy}>
    <h3 className="font-medium">Groww recordings · Cloud storage</h3>
    <div className="flex flex-wrap items-end gap-3">
      <label className="field">Session date · IST<input className="input" type="date" value={date} onChange={e=>{setDate(e.target.value);setParts([]);}} /></label>
      {part && <>
        <label className="field">Stream<select className="input" value={stream} onChange={e=>{setSymbol(e.target.value);setSelected("");}}>
          {symbols.map(s=><option key={s}>{s}</option>)}</select></label>
        <label className="field">Recording · IST<select className="input" value={part.id} onChange={e=>setSelected(e.target.value)}>
          {slices.map(p=><option key={p.id} value={p.id}>{clock.format(new Date(p.first))} – {clock.format(new Date(p.last))} · {p.samples} samples</option>)}
        </select></label>
      </>}
      <button className="btn btn-sm" onClick={()=>setRefresh(n=>n+1)}>Refresh</button>
    </div>
    {part ? <div className="flex flex-wrap items-center gap-3">
      <button className="btn-primary" onClick={()=>load([part])}>Replay recording</button>
      {windowParts.length>1 && <button className="btn" onClick={()=>load(windowParts)}>
        Replay from {clock.format(new Date(windowParts[0].first))} to {clock.format(new Date(part.last))} IST
      </button>}
      {busy && <span className="hint" role="status">{progress}</span>}
      <a href={link(part)} className="text-sm underline" download>Download CSV</a>
    </div> : <p className="hint">{loading?"Loading recordings…":"No uploaded recordings for this date. New batches normally appear within two minutes."}</p>}
    {error && <ErrorNote>{error}</ErrorNote>}
  </fieldset>;
}
