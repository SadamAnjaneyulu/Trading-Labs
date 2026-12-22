"use client";

import { useEffect, useState } from "react";
import type { Candle } from "@/lib/live/candles";
import { TIMEFRAMES, tfName } from "@/lib/live/candles";
import { ticks } from "@/lib/ticks";

export const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : n < 10 ? 4 : 2 });

export type ChartStyle = "line" | "candles";
export type Level = { price: number; label: string; strong?: boolean };

/** Line or candles and the timeframe, remembered in this browser. */
export function useChartChoice(key: string, timeframe: number, allowed: readonly number[] = TIMEFRAMES) {
  const [state, set] = useState<{ style: ChartStyle; tf: number }>({ style: "candles", tf: timeframe });
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if ((saved?.style === "line" || saved?.style === "candles") && allowed.includes(saved.tf)) set(saved);
    } catch { /* storage is blocked: keep the first choice */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once
  }, [key]);
  const save = (next: { style: ChartStyle; tf: number }) => {
    set(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* nothing to remember it in */ }
  };
  return { ...state, setStyle: (style: ChartStyle) => save({ ...state, style }), setTf: (tf: number) => save({ ...state, tf }) };
}

export function ChartControls({ choice, allowed = TIMEFRAMES }: { choice: ReturnType<typeof useChartChoice>; allowed?: readonly number[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Chart type" className="flex rounded-[6px] border border-line-strong p-0.5">
        {(["candles", "line"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={choice.style === s} onClick={() => choice.setStyle(s)}
            className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${choice.style === s ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{s === "line" ? "Line" : "Candles"}</button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[14.5px] text-dim">Timeframe
        <select className="input num !w-auto" value={choice.tf} onChange={(e) => choice.setTf(Number(e.target.value))}>
          {allowed.map((m) => <option key={m} value={m}>{tfName(m)}</option>)}
        </select>
      </label>
    </div>
  );
}

/**
 * Prices as a line or as candles. `slots` is the number of bar places on the axis, so an unfinished
 * day leaves its remaining time empty, with `range` drawn over it.
 */
export function PriceChart({ bars, slots, style, label, axis, time, levels = [], range, tall }: {
  bars: Candle[]; slots: number; style: ChartStyle; label: string;
  /** Text under the axis at a slot. */ axis: (slot: number) => string;
  /** Text for the bar under the pointer. */ time: (at: number) => string;
  levels?: Level[]; range?: { low: number; high: number } | null; tall?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const last = bars.at(-1)!;
  const cursor = (hover != null && bars.find((b) => b.slot === hover)) || last;
  const all = [...levels.map((l) => l.price), ...(range ? [range.low, range.high] : [])];
  const high = Math.max(...bars.map((b) => b.high), ...all), low = Math.min(...bars.map((b) => b.low), ...all);
  const pad = (high - low) * 0.06 || high * 0.001 || 1, top = high + pad, bottom = low - pad;
  const n = Math.max(slots, last.slot + 1);
  const x = (slot: number) => ((slot + 0.5) / n) * 1000;
  const y = (v: number) => (100 * (top - v)) / (top - bottom);
  const path = bars.map((b, i) => (i && b.slot === bars[i - 1].slot + 1 ? "L" : "M") + x(b.slot).toFixed(2) + "," + y(b.close).toFixed(3)).join("");
  const now = x(last.slot);
  const body = (1000 / n) * 0.68;
  const tag = "absolute left-0 -translate-y-1/2 whitespace-nowrap";
  const marks = ticks(bottom, top);
  // Level names that would sit on top of each other are left to the table.
  const named: Level[] = [];
  for (const l of [...levels].sort((a, b) => Number(b.strong) - Number(a.strong)))
    if (named.every((m) => Math.abs(y(m.price) - y(l.price)) > 6)) named.push(l);
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="num flex flex-wrap gap-x-4 gap-y-1 text-[14.5px] text-dim">
        <span className="font-medium text-text">{time(cursor.at)}</span>
        <span>Open {price(cursor.open)}</span><span>High {price(cursor.high)}</span><span>Low {price(cursor.low)}</span><span>Close {price(cursor.close)}</span>
      </figcaption>
      <div className="flex gap-3">
        <div className={`relative min-w-0 grow ${tall ? "h-80 sm:h-[26rem]" : "h-64 sm:h-80"}`}>
          <svg className="absolute inset-0 size-full cursor-crosshair" viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label={label}
            onPointerLeave={() => setHover(null)} onPointerMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const slot = ((e.clientX - box.left) / box.width) * n - 0.5;
              setHover(bars.reduce((a, b) => (Math.abs(b.slot - slot) < Math.abs(a.slot - slot) ? b : a)).slot);
            }}>
            {marks.map((v) => <line key={v} x2="1000" y1={y(v)} y2={y(v)} className="stroke-line" vectorEffect="non-scaling-stroke" />)}
            {range && now < 1000 - body && <>
              <rect x={now} width={1000 - now} y={y(range.high)} height={y(range.low) - y(range.high)} className="fill-accent-soft" />
              {[range.high, range.low].map((v) => <line key={v} x1={now} x2="1000" y1={y(v)} y2={y(v)} className="stroke-accent" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
            </>}
            {levels.map((l, i) => <line key={i} x2="1000" y1={y(l.price)} y2={y(l.price)} className={l.strong ? "stroke-accent" : "stroke-second"} strokeWidth="1.5" strokeDasharray={l.strong ? undefined : "6 4"} vectorEffect="non-scaling-stroke" />)}
            {style === "line" ? (
              <path d={path} data-style="line" className="stroke-text" fill="none" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            ) : bars.map((b) => {
              const up = b.close >= b.open;
              return (
                <g key={b.slot} data-style="candle" className={up ? "fill-gain stroke-gain" : "fill-loss stroke-loss"}>
                  <line x1={x(b.slot)} x2={x(b.slot)} y1={y(b.high)} y2={y(b.low)} vectorEffect="non-scaling-stroke" />
                  <rect x={x(b.slot) - body / 2} width={body} y={y(Math.max(b.open, b.close))} height={Math.max(0.35, Math.abs(y(b.open) - y(b.close)))} stroke="none" />
                </g>
              );
            })}
            {hover != null && <line x1={x(cursor.slot)} x2={x(cursor.slot)} y2="100" className="stroke-mute" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
          </svg>
          {named.map((l) => <span key={l.label} className="num pointer-events-none absolute left-1 -translate-y-full rounded-[3px] bg-panel/85 px-1 text-[12.5px] text-dim" style={{ top: `${y(l.price)}%` }}>{l.label} {price(l.price)}</span>)}
          {range && now < 720 && ([[range.high, "usual high", "bottom"], [range.low, "usual low", "top"]] as const).map(([v, text, side]) =>
            <span key={text} className={`num pointer-events-none absolute right-2 text-[14.5px] text-accent ${side === "bottom" ? "pt-1" : "-translate-y-full pb-1"}`} style={{ top: `${y(v)}%` }}><b className="font-semibold">{price(v)}</b> {text}<span className="max-sm:hidden"> from here</span></span>)}
        </div>
        <div className="num relative w-[5.5rem] flex-none text-[13.5px] text-mute">
          {marks.filter((v) => Math.abs(y(v) - y(last.close)) > 5 && y(v) > 1 && y(v) < 99).map((v) => <span key={v} className={tag} style={{ top: `${y(v)}%` }}>{price(v)}</span>)}
          <span className={`${tag} rounded-[4px] bg-text px-1.5 py-0.5 font-medium text-panel`} style={{ top: `${y(last.close)}%` }}>{price(last.close)}</span>
        </div>
      </div>
      <div className="num flex justify-between pr-[6.25rem] text-[13.5px] text-mute">
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t, i) => <span key={t} className={i % 5 ? "hidden sm:inline" : ""}>{axis(Math.round(t * (n - 1)))}</span>)}
      </div>
    </figure>
  );
}
