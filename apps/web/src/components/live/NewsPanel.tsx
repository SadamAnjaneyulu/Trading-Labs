"use client";

import { useState } from "react";
import type { News } from "@/lib/news/feeds";
import { chain, node, NODES, STEPS, type Kind } from "@/lib/news/graph";
import { useMarketData } from "./useMarketData";

const ago = (at: number, now: number) => {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};
const KINDS: [Kind, string][] = [["event", "Events"], ["money", "Currencies, commodities, crypto"], ["market", "Index markets"], ["sector", "Indian sectors"]];

/** What follows from one point of the map, a step at a time. */
export function Chain({ id }: { id: string }) {
  const [up, setUp] = useState<1 | -1>(1);
  const start = node(id)!;
  const effects = chain(id, up);
  return (
    <div className="space-y-2 rounded-[var(--r-ctl)] bg-accent-soft px-2 py-2 text-caption">
      <div className="flex flex-wrap items-center gap-1">
        <span className="min-w-0 flex-1 font-semibold">{start.name} goes</span>
        {([1, -1] as const).map((w) => <button key={w} type="button" aria-pressed={up === w} onClick={() => setUp(w)}
          className={`cursor-pointer rounded-[var(--r-ctl)] border px-2 ${up === w ? "border-accent font-semibold text-accent" : "border-line-strong text-dim"}`}>{w > 0 ? "up" : "down"}</button>)}
      </div>
      {!effects.length && <p className="text-mute">The map has no link leading on from here.</p>}
      {Array.from({ length: STEPS }, (_, i) => i + 1).map((step) => {
        const list = effects.filter((e) => e.step === step);
        return list.length > 0 && (
          <div key={step}>
            <p className="text-mute">{step === 1 ? "First" : step === 2 ? "Then" : "After that"}</p>
            <ul>{list.map((e) => (
              <li key={e.id} title={e.why}>
                <span className={e.way > 0 ? "text-gain" : e.way < 0 ? "text-loss" : "text-mute"}>{e.way > 0 ? "▲" : e.way < 0 ? "▼" : "◆ mixed"}</span>{" "}
                {node(e.id)!.name}
                <span className="text-mute">{node(e.id)!.stocks ? ` (${node(e.id)!.stocks})` : ""}
                  {step > 1 ? `, through ${node(e.via)!.name}` : ""}: {e.why}{e.loose ? "; often breaks" : ""}</span>
              </li>
            ))}</ul>
          </div>
        );
      })}
    </div>
  );
}

/** Live headlines, each placed on the map of what moves what. */
export function NewsPanel({ paused }: { paused: boolean }) {
  const { data, error } = useMarketData<News>("/api/news", 60_000, paused);
  const [only, setOnly] = useState("");
  const [open, setOpen] = useState("");
  // A headline is about a point if it names it, or if something it names leads there.
  const items = data?.items.filter((i) => !only || i.nodes.some((n) => n === only || chain(n).some((e) => e.id === only && e.step === 1))) ?? [];
  const now = Date.now();
  return (
    <div className="space-y-2 px-3.5 py-3">
      <select className="input w-full" aria-label="Start from" value={only} onChange={(e) => setOnly(e.target.value)}>
        <option value="">All news</option>
        {KINDS.map(([kind, label]) => <optgroup key={kind} label={label}>
          {NODES.filter((n) => n.kind === kind).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </optgroup>)}
      </select>
      {only && <Chain key={only} id={only} />}
      {error && <p className="hint" role="status">{error}</p>}
      {!data && !error && <p className="hint">{paused ? "Paused." : "Reading the news. The first read can take half a minute."}</p>}
      {data && !items.length && <p className="hint">No headline about this just now.</p>}
      <ul className="max-h-[32rem] divide-y divide-line-soft overflow-y-auto">{items.map((i) => (
        <li key={i.url} className="space-y-1 py-2">
          <a href={i.url} target="_blank" rel="noopener noreferrer" className="block text-label hover:text-accent">{i.title}</a>
          <p className="text-caption text-mute">{ago(i.at, now)} · {i.source}{i.official && " · official"}{(i.sites ?? 1) > 1 && ` · ${i.sites} sites`}</p>
          {i.dir && node(i.nodes[0]) && <p className="text-caption text-mute">AI read, not tested: {node(i.nodes[0])!.name}{" "}
            <span className={i.dir === "up" ? "text-gain" : "text-loss"}>{i.dir === "up" ? "▲ up" : "▼ down"}</span></p>}
          <div className="flex flex-wrap gap-1">{i.nodes.map((id) => node(id) && (
            <button key={id} type="button" aria-expanded={open === i.url + id} onClick={() => setOpen(open === i.url + id ? "" : i.url + id)}
              className="cursor-pointer rounded-[var(--r-ctl)] border border-line-strong px-1.5 text-caption text-dim hover:text-text">{node(id)!.name}</button>
          ))}</div>
          {i.nodes.map((id) => open === i.url + id && <Chain key={id} id={id} />)}
        </li>
      ))}</ul>
      <p className="hint">The links are the usual ones, written by hand. Only US to India has been tested on prices. {data?.items.some((i) => i.dir) ? "Where shown, an AI's reading of which way the news points is not tested." : "Nothing here reads which way the news went; you pick up or down."}
        {data?.missing.length ? ` Not reached just now: ${data.missing.join(", ")}.` : ""} News search by <a className="underline" href="https://www.gdeltproject.org/" target="_blank" rel="noopener noreferrer">the GDELT Project</a>.</p>
    </div>
  );
}
