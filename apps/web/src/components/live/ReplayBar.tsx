"use client";

import { useEffect, useRef, useState } from "react";
import { offsetMs, ZONES, type ChartVenue } from "@/lib/live/candles";

const stamp = (at: number, venue: ChartVenue, tf: number) => {
  const text = new Date(at + offsetMs(at, venue)).toISOString();
  return tf >= 1440 ? text.slice(0, 10) : `${text.slice(0, 10)} ${text.slice(11, 16)} ${ZONES[venue]}`;
};

/** Steps through past bars, one at a time or playing. `until` is the time of the last bar shown. */
export function ReplayBar({ bars, until, set, venue, tf }: { bars: { at: number }[]; until: number; set: (until: number | null) => void; venue: ChartVenue; tf: number }) {
  const [playing, setPlaying] = useState(false);
  let found = 0;
  while (found + 1 < bars.length && bars[found + 1].at <= until) found++;
  const end = bars.length - 1;
  const move = (to: number) => { const bar = bars[Math.min(end, Math.max(0, to))]; if (bar) set(bar.at); };
  // The newest bars are read from a ref, so a refresh of the data does not restart the clock.
  const next = useRef(() => {});
  next.current = () => { if (found >= end) setPlaying(false); else move(found + 1); };
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => next.current(), 700);
    return () => clearInterval(timer);
  }, [playing]);
  return (
    <div role="group" aria-label="Replay" className="flex flex-wrap items-center gap-2 rounded-[var(--r-pane)] border border-accent bg-accent-soft px-3 py-2">
      <span className="text-label font-semibold text-accent">Replay</span>
      <button type="button" className="btn btn-sm" onClick={() => { setPlaying(false); move(found - 1); }} disabled={found <= 0}>Step back</button>
      <button type="button" className="btn btn-sm" aria-pressed={playing} onClick={() => setPlaying(!playing)} disabled={found >= end}>{playing ? "Pause" : "Play"}</button>
      <button type="button" className="btn btn-sm" onClick={() => { setPlaying(false); move(found + 1); }} disabled={found >= end}>Next bar</button>
      <input type="range" aria-label="Replay position" className="min-w-[140px] flex-1" min={0} max={end} value={found} onChange={(e) => { setPlaying(false); move(Number(e.target.value)); }} />
      <span className="num text-label text-dim">{stamp(until, venue, tf)}</span>
      <button type="button" className="btn-primary btn-sm" onClick={() => set(null)}>Back to live</button>
    </div>
  );
}
