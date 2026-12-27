"use client";

import { useState } from "react";
import type { News } from "@/lib/news/feeds";
import { THEMES } from "@/lib/news/links";
import { useMarketData } from "./useMarketData";

const ago = (at: number, now: number) => {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};
const byId = new Map(THEMES.map((t) => [t.id, t]));

function Effects({ id }: { id: string }) {
  const t = byId.get(id)!;
  return (
    <div className="space-y-0.5 rounded-[var(--r-ctl)] bg-accent-soft px-2 py-1.5 text-caption">
      <p className="font-semibold">When {t.when}:</p>
      {t.helps.length > 0 && <p><span className="text-gain">Usually helps</span> {t.helps.join("; ")}</p>}
      {t.hurts.length > 0 && <p><span className="text-loss">Usually hurts</span> {t.hurts.join("; ")}</p>}
      <p className="text-mute">{t.why}</p>
    </div>
  );
}

/** Live headlines, each with the markets it can reach. */
export function NewsPanel({ paused }: { paused: boolean }) {
  const { data, error } = useMarketData<News>("/api/news", 60_000, paused);
  const [only, setOnly] = useState("");
  const [open, setOpen] = useState("");
  const items = data?.items.filter((i) => !only || i.themes.includes(only)) ?? [];
  const now = Date.now();
  return (
    <div className="space-y-2 px-3.5 py-3">
      <select className="input w-full" aria-label="Show news about" value={only} onChange={(e) => setOnly(e.target.value)}>
        <option value="">All news</option>
        {THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      {only && <Effects id={only} />}
      {error && <p className="hint" role="status">{error}</p>}
      {!data && !error && <p className="hint">{paused ? "Paused." : "Reading the news. The first read takes about 15 seconds."}</p>}
      {data && !items.length && <p className="hint">No headline about this in the last day.</p>}
      <ul className="max-h-[32rem] divide-y divide-line-soft overflow-y-auto">{items.map((i) => (
        <li key={i.url} className="space-y-1 py-2">
          <a href={i.url} target="_blank" rel="noopener noreferrer" className="block text-label hover:text-accent">{i.title}</a>
          <p className="text-caption text-mute">{ago(i.at, now)} · {i.source}{i.official && " · official"}</p>
          <div className="flex flex-wrap gap-1">{i.themes.map((id) => byId.has(id) && (
            <button key={id} type="button" aria-expanded={open === i.url + id} onClick={() => setOpen(open === i.url + id ? "" : i.url + id)}
              className="cursor-pointer rounded-[var(--r-ctl)] border border-line-strong px-1.5 text-caption text-dim hover:text-text">{byId.get(id)!.name}</button>
          ))}</div>
          {i.themes.map((id) => open === i.url + id && <Effects key={id} id={id} />)}
        </li>
      ))}</ul>
      <p className="hint">The links are usual business links, not tested on prices. Nothing here says which way the news went.
        {data?.missing.length ? ` Not reached just now: ${data.missing.join(", ")}.` : ""} News search by <a className="underline" href="https://www.gdeltproject.org/" target="_blank" rel="noopener noreferrer">the GDELT Project</a>.</p>
    </div>
  );
}
