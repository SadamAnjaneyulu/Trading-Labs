"use client";

import { useEffect, useState, type PointerEvent } from "react";
import { clock, signed, tone } from "./format";

/** [time in ms, positions P&L] */
export type Point = [number, number];

const STORE = "tl.pnl.v1";
const KEEP = 3000;
/** Two readings further apart than this are not joined: the page was closed or could not read. */
const GAP = 150_000;

/**
 * The day's P&L as this browser has seen it. Brokers give no history of it, so the line can only start when the
 * page is first opened. `key` names the day and the accounts; a different key starts a new line.
 */
export function usePnlHistory(key: string, value: number | null, at: number): Point[] {
  const [held, setHeld] = useState<{ key: string; points: Point[] }>({ key: "", points: [] });
  useEffect(() => {
    if (!key) return;
    setHeld((h) => {
      let points = h.key === key ? h.points : [];
      if (h.key !== key) {
        try {
          const saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
          if (saved?.key === key && Array.isArray(saved.points)) points = saved.points;
        } catch { /* a browser that keeps nothing still draws this visit */ }
      }
      const last = points[points.length - 1];
      if (value === null || !at || (last && at - last[0] < 5_000)) return h.key === key ? h : { key, points };
      const next: Point[] = [...points.slice(1 - KEEP), [at, value]];
      try {
        localStorage.setItem(STORE, JSON.stringify({ key, points: next }));
      } catch { /* same */ }
      return { key, points: next };
    });
  }, [key, value, at]);
  return held.key === key ? held.points : [];
}

export function extremes(points: Point[]) {
  if (!points.length) return null;
  const values = points.map((p) => p[1]);
  const high = Math.max(...values), low = Math.min(...values);
  return { high, low, fromHigh: values[values.length - 1] - high };
}

/** Green above zero, red below it, with the zero line always in view. */
export function PnlCurve({ points }: { points: Point[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  if (points.length < 2) {
    return <div className="flex h-[150px] items-center justify-center rounded-[6px] border border-dashed border-line md:h-[180px]"><p className="hint">The P&amp;L line starts with the next update.</p></div>;
  }
  const W = 1000, H = 200;
  const start = points[0][0];
  // At least five minutes wide, so the first few readings are not stretched across the whole box.
  const span = Math.max(points[points.length - 1][0] - start, 300_000);
  const values = points.map((p) => p[1]);
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values);
  const pad = (top - bottom || 1) * 0.08;
  const x = (t: number) => ((t - start) / span) * W;
  const y = (v: number) => ((top + pad - v) / (top - bottom + 2 * pad)) * H;
  const zero = y(0);
  const runs: Point[][] = [];
  for (const p of points) {
    const run = runs[runs.length - 1];
    if (run && p[0] - run[run.length - 1][0] <= GAP) run.push(p);
    else runs.push([p]);
  }
  const line = runs.map((run) => run.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("")).join("");
  const area = runs.map((run) => `M${x(run[0][0])},${zero}${run.map((p) => `L${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("")}L${x(run[run.length - 1][0])},${zero}Z`).join("");
  const shown = points[picked ?? points.length - 1];

  function pick(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const t = start + ((e.clientX - box.left) / box.width) * span;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i][0] - t) < Math.abs(points[best][0] - t)) best = i;
    setPicked(best);
  }

  return (
    <figure className="space-y-1">
      <div className="relative h-[150px] touch-pan-y md:h-[180px]" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setPicked(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full" role="img"
          aria-label={`Positions P&L from ${clock.format(start)} to ${clock.format(points[points.length - 1][0])}, now ${signed(values[values.length - 1])}`}>
          <clipPath id="pnl-above"><rect x="0" y="0" width={W} height={zero} /></clipPath>
          <clipPath id="pnl-below"><rect x="0" y={zero} width={W} height={H - zero} /></clipPath>
          {(["above", "below"] as const).map((side) => (
            <g key={side} clipPath={`url(#pnl-${side})`} className={side === "above" ? "text-gain" : "text-loss"}>
              <path d={area} fill="currentColor" opacity="0.16" />
              <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </g>
          ))}
          <line x1="0" x2={W} y1={zero} y2={zero} className="stroke-line-strong" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        </svg>
        {picked !== null && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-mute" style={{ left: `${(x(shown[0]) / W) * 100}%` }} />}
        <span aria-hidden className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel bg-text"
          style={{ left: `${(x(shown[0]) / W) * 100}%`, top: `${(y(shown[1]) / H) * 100}%` }} />
      </div>
      <figcaption className="hint flex flex-wrap justify-between gap-x-4">
        <span>Seen by this browser since {clock.format(start)} IST</span>
        <span className="figure">{clock.format(shown[0])} <b className={`font-semibold ${tone(shown[1])}`}>{signed(shown[1])}</b></span>
      </figcaption>
    </figure>
  );
}
