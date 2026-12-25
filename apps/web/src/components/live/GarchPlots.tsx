"use client";

import { useState } from "react";
import { day, monthTicks } from "@/lib/live/garch";
import { decimals, ticks } from "@/lib/ticks";
import { useWidth } from "../Box3D";

const LEFT = 46, FOOT = 26, TOP = 8;

/** A plot with a marked height axis. `draw` gets the two scales; words keep their size at any width. */
export function Frame({ title, height = 250, count, low, high, unit = "%", marks, onPick, draw, right = 6 }: {
  title: string; height?: number; count: number; low: number; high: number; unit?: string; marks: { k: number; text: string }[]; right?: number;
  onPick?: (k: number) => void; draw: (x: (k: number) => number, y: (v: number) => number, wide: number) => React.ReactNode;
}) {
  const [ref, W] = useWidth();
  const inner = Math.max(10, W - LEFT - right), wide = inner / Math.max(1, count);
  const x = (k: number) => LEFT + wide * (k + 0.5), y = (v: number) => TOP + ((height - TOP - FOOT) * (high - v)) / (high - low || 1);
  const levels = ticks(low, high, 5), places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  const pick = onPick && ((e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onPick(Math.max(0, Math.min(count - 1, Math.floor((((e.clientX - r.left) * W) / (r.width || W) - LEFT) / wide))));
  });
  return (
    <div ref={ref} className="min-w-0">
      <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={title} onPointerMove={pick} onPointerDown={pick}>
        {levels.map((v) => <g key={v}>
          <line x1={LEFT} x2={W - right} y1={y(v)} y2={y(v)} className="stroke-line [stroke-dasharray:2_3]" />
          <text x={LEFT - 7} y={y(v) + 4} textAnchor="end" className="num fill-dim text-caption">{(v || 0).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places })}{unit}</text>
        </g>)}
        {draw(x, y, wide)}
        {marks.map((t) => <text key={t.k} x={Math.max(LEFT + 14, Math.min(W - 22, x(t.k)))} y={height - 7} textAnchor="middle" className="num fill-dim text-caption">{t.text}</text>)}
      </svg>
    </div>
  );
}

export function Key({ items }: { items: { color: string; line?: boolean; dash?: boolean; name: string }[] }) {
  return <p className="flex flex-wrap gap-x-4 gap-y-1 text-label text-dim">
    {items.map((i) => <span key={i.name} className="inline-flex items-center gap-1.5">
      <svg width="16" height="12" aria-hidden className={i.color}>{i.line ? <line x2="16" y1="6" y2="6" stroke="currentColor" strokeWidth="2.5" strokeDasharray={i.dash ? "5 3" : undefined} /> : <rect x="2" width="12" height="12" rx="2" fill="currentColor" />}</svg>{i.name}
    </span>)}
  </p>;
}

/** Each day's move inside a band of two standard deviations: one fixed width, then the width GARCH gave that day. */
export function Bands({ dates, returns, sigma, flat, mean, band }: { dates: string[]; returns: number[]; sigma: number[]; flat: number; mean: number; band: number }) {
  const [at, setAt] = useState<number | null>(null);
  const top = 1.06 * Math.max(...returns.map(Math.abs), ...sigma.map((s) => band * s + Math.abs(mean)), band * flat);
  const marks = monthTicks(dates, 5), n = dates.length, k = at != null && at < n ? at : null;
  const one = (name: string, width: (i: number) => number, dash: boolean) => {
    const out = returns.map((r, i) => Math.abs(r - mean) > band * width(i)), count = out.filter(Boolean).length;
    return (
      <figure className="min-w-0 space-y-2">
        <figcaption className="text-title font-semibold">{name}: {count} of {n} days fell outside</figcaption>
        <Key items={[{ color: "text-calm", name: "Inside the band" }, { color: "text-storm", name: "Outside" }, { color: dash ? "text-text" : "text-storm", line: true, dash, name: `±${band}σ band` }]} />
        <Frame title={`${name}, daily moves in a two sigma band`} count={n} low={-top} high={top} marks={marks} onPick={setAt} draw={(x, y, wide) => {
          const edge = (s: number) => dates.map((_, i) => `${x(i).toFixed(1)},${y(mean + s * band * width(i)).toFixed(1)}`);
          return <>
            {!dash && <polygon points={[...edge(1), ...edge(-1).reverse()].join(" ")} className="fill-storm" opacity="0.13" />}
            {returns.map((r, i) => <line key={i} x1={x(i)} x2={x(i)} y1={y(0)} y2={y(r)} className={out[i] ? "stroke-storm" : "stroke-calm"} strokeWidth={Math.max(1, Math.min(5, wide * 0.62))} />)}
            <line x1={x(0)} x2={x(n - 1)} y1={y(0)} y2={y(0)} className="stroke-line-strong" />
            {[1, -1].map((s) => <polyline key={s} points={edge(s).join(" ")} fill="none" className={dash ? "stroke-text" : "stroke-storm"} strokeWidth="2" strokeDasharray={dash ? "7 5" : undefined} strokeLinejoin="round" />)}
            {k != null && <line x1={x(k)} x2={x(k)} y1={TOP} y2={y(-top)} className="stroke-text" strokeDasharray="2 3" />}
          </>;
        }} />
      </figure>
    );
  };
  return (
    <div className="space-y-3">
      <div className="grid gap-6 xl:grid-cols-2">{one("One constant volatility", () => flat, true)}{one("GARCH, a volatility that changes", (i) => sigma[i], false)}</div>
      <p className="num text-center text-body">{k == null ? <span className="text-dim">Point at a day to read it.</span>
        : `${day(dates[k])}: moved ${returns[k].toFixed(2)}%. Constant band ±${(band * flat).toFixed(2)}%, GARCH band ±${(band * sigma[k]).toFixed(2)}%.`}</p>
    </div>
  );
}

/** The forecast for each recent day and the next one, against a limit the reader sets. */
export function LimitPlot({ days, limit }: { days: { name: string; label: string; sigma: number }[]; limit: number }) {
  const top = 1.12 * Math.max(limit, ...days.map((d) => d.sigma));
  return (
    <Frame title="Volatility forecast for each day against the limit" height={240} count={days.length} low={0} high={top}
      marks={days.map((d, k) => ({ k, text: d.name }))} draw={(x, y, wide) => <>
        {days.map((d, k) => { const w = Math.min(64, wide * 0.62); return (
          <g key={d.label}><rect x={x(k) - w / 2} width={w} y={y(d.sigma)} height={y(0) - y(d.sigma)} rx="2" className={d.sigma > limit ? "fill-storm" : "fill-calm"} stroke={k === days.length - 1 ? "currentColor" : undefined} strokeWidth="2" />
            {wide > 40 && <text x={x(k)} y={y(0) - 9} textAnchor="middle" className="num fill-black text-label font-semibold">{d.sigma.toFixed(2)}</text>}<title>{`${d.label}: ${d.sigma.toFixed(2)}%`}</title></g>
        ); })}
        <line x1={x(-0.5)} x2={x(days.length - 0.5)} y1={y(limit)} y2={y(limit)} className="stroke-text" strokeWidth="2" strokeDasharray="7 5" />
      </>} />
  );
}

/** How the forecast settles from here, and how it would after one large move. */
export function DecayPlot({ base, shocked, long }: { base: number[]; shocked: number[]; long: number }) {
  const n = base.length, all = [...base, ...shocked, ...(long < 4 * base[0] ? [long] : [])];
  const top = Math.max(...all) * 1.06, bottom = Math.max(0, Math.min(...all) * 0.9);
  const marks = [0, 10, 20, 30, 40, 50].filter((k) => k < n).map((k) => ({ k, text: k ? `${k} days` : "Next" }));
  return (
    <Frame title="How the forecast settles over the next sessions" height={260} count={n} low={bottom} high={top} marks={marks} draw={(x, y) => {
      const path = (v: number[]) => v.map((s, k) => `${x(k).toFixed(1)},${y(s).toFixed(1)}`).join(" ");
      return <>
        {long <= top && <line x1={x(0)} x2={x(n - 1)} y1={y(long)} y2={y(long)} className="stroke-mute" strokeDasharray="4 5" strokeWidth="1.5" />}
        <polyline points={path(shocked)} fill="none" className="stroke-storm" strokeWidth="3" strokeLinejoin="round" />
        <polyline points={path(base)} fill="none" className="stroke-calm" strokeWidth="3" strokeLinejoin="round" />
      </>;
    }} />
  );
}
