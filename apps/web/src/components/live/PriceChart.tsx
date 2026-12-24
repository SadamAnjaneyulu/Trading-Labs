"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries, createChart, CrosshairMode, LineSeries, LineStyle,
  type IChartApi, type ISeriesApi, type UTCTimestamp,
} from "lightweight-charts";
import { atOf, distance, loadDrawings, pointsNeeded, saveDrawings, TOOLS, type Drawing, type Point, type Tool } from "@/lib/live/drawings";
import { Countdown, Drawings, scaleX } from "./chartPrimitives";
import { barStart, offsetMs, TIMEFRAMES, tfName, tfShort, ZONES, type ChartVenue } from "@/lib/live/candles";
import type { SessionBar } from "@/lib/live/sessionBars";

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

const button = (on: boolean) => `h-8 cursor-pointer rounded-[4px] px-2 text-[14px] sm:px-2.5 ${on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`;

export function ChartControls({ choice, allowed = TIMEFRAMES }: { choice: ReturnType<typeof useChartChoice>; allowed?: readonly number[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Timeframe" className="num flex flex-wrap rounded-[6px] border border-line-strong p-0.5">
        {allowed.map((m) => <button key={m} type="button" title={tfName(m)} aria-pressed={choice.tf === m} onClick={() => choice.setTf(m)} className={button(choice.tf === m)}>{tfShort(m)}</button>)}
      </div>
      <div role="group" aria-label="Chart type" className="flex rounded-[6px] border border-line-strong p-0.5">
        {(["candles", "line"] as const).map((s) => <button key={s} type="button" aria-pressed={choice.style === s} onClick={() => choice.setStyle(s)} className={button(choice.style === s)}>{s === "line" ? "Line" : "Candles"}</button>)}
      </div>
    </div>
  );
}

const clockText = (at: number, venue: ChartVenue, seconds = false) =>
  new Date(at + offsetMs(at, venue)).toISOString().slice(11, seconds ? 19 : 16);
const stamp = (at: number, venue: ChartVenue, tf: number) => {
  const day = new Date(at + offsetMs(at, venue)).toISOString().slice(0, 10);
  return tf >= 10080 ? `Week of ${day}` : tf >= 1440 ? day : `${day} ${clockText(at, venue)} ${ZONES[venue]}`;
};

/** The time now, once a second. 0 until the page is running in the browser. */
function useNow() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** When the session ends, as minutes after the exchange's midnight. */
const CLOSES: Record<ChartVenue, number> = { india: 15 * 60 + 30, crypto: 24 * 60, us: 16 * 60 };

/** How long the current bar has left, or null when the chart is not running up to now. */
export function barLeft(now: number, lastAt: number, tf: number, venue: ChartVenue): string | null {
  if (tf >= 1440 || !now) return null;
  const start = barStart(now, tf, venue);
  if (lastAt < start - tf * 60_000 || lastAt > start) return null;
  const local = now + offsetMs(now, venue), midnight = local - (local % 86_400_000);
  const end = Math.min(start + tf * 60_000, midnight + CLOSES[venue] * 60_000 - offsetMs(now, venue));
  const left = Math.ceil((end - now) / 1000);
  if (left <= 0) return null;
  const clock = `${Math.floor(left / 60) % 60}:${String(left % 60).padStart(2, "0")}`;
  return left >= 3600 ? `${Math.floor(left / 3600)}:${clock.padStart(5, "0")}` : clock;
}

/** The theme tokens as colours, read again when the theme changes. */
function useColours() {
  const [theme, set] = useState(0);
  useEffect(() => {
    const watch = new MutationObserver(() => set((n) => n + 1));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => watch.disconnect();
  }, []);
  return theme;
}
const token = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim() || fallback;

const ICONS: Record<Tool | "remove" | "clear", string> = {
  cursor: "M5 3l10 8-4.5.5 2.5 5-2 1-2.5-5L5 15.500z",
  trend: "M4 15L16 5M4 15h.01M16 5h.01",
  ray: "M3 16L17 4M13 4h4v4",
  level: "M3 10h14M7 10h.01",
  box: "M4 6h12v8H4z",
  fib: "M3 4h14M3 8h14M3 11h14M3 16h14",
  remove: "M5 6h10M8 6V4h4v2M6 6l1 10h6l1-10",
  clear: "M4 4l12 12M16 4L4 16",
};

function ToolButton({ icon, label, on, onClick, disabled }: { icon: keyof typeof ICONS; label: string; on?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick}
      className={`flex h-9 w-9 flex-none cursor-pointer items-center justify-center rounded-[4px] disabled:cursor-default disabled:opacity-35 ${on ? "bg-accent-soft text-accent" : "text-dim hover:bg-raise hover:text-text"}`}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICONS[icon]} /></svg>
    </button>
  );
}

const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * Prices as candles or a line. Drag to move in time or price, use the wheel or pinch to zoom, drag the price
 * scale to stretch it, double click a scale to reset it. Every level is a line with its price on the scale.
 */
export function PriceChart({ bars, style, tf, venue, label, levels = [], fit, live, drawKey }: {
  bars: SessionBar[]; style: ChartStyle; tf: number; venue: ChartVenue; label: string;
  levels?: Level[];
  /** When this text changes the view goes back to the newest bars. */ fit: string;
  /** Shows the exchange clock and the time left in the bar. */ live?: boolean;
  /** Names the instrument whose drawings these are. Without it there are no drawing tools. */ drawKey?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> } | null>(null);
  const shown = useRef("");
  const levelsNow = useRef<Level[]>(levels);
  levelsNow.current = levels;
  const [hover, setHover] = useState<number | null>(null);
  const theme = useColours();
  const last = bars.at(-1)!;
  const digits = last.close < 1 ? 6 : last.close < 10 ? 4 : 2;
  const now = useNow();

  // Drawing: a tool is picked at the side, points are clicked on the chart, and the lines are kept in this browser.
  const [tool, setTool] = useState<Tool>("cursor");
  const [kept, setKept] = useState<{ key: string; list: Drawing[] }>({ key: "", list: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ first: Point; to: Point } | null>(null);
  const marks = useRef<{ drawings: Drawings; countdown: Countdown } | null>(null);
  const drawings = drawKey && kept.key === drawKey ? kept.list : [];
  useEffect(() => {
    setKept({ key: drawKey ?? "", list: drawKey ? loadDrawings(drawKey) : [] });
    setSelected(null);
    setDraft(null);
    setTool("cursor");
  }, [drawKey]);
  const keep = (list: Drawing[]) => {
    if (!drawKey) return;
    setKept({ key: drawKey, list });
    saveDrawings(drawKey, list);
  };
  const pick = (next: Tool) => { setTool(next); setDraft(null); setSelected(null); };
  const removeSelected = () => { keep(drawings.filter((d) => d.id !== selected)); setSelected(null); };
  useEffect(() => {
    if (!selected) return;
    const press = (e: KeyboardEvent) => {
      if ((e.key === "Delete" || e.key === "Backspace") && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as Element).tagName)) removeSelected();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });
  const clicked = useRef<(at: { x: number; y: number }) => void>(() => {});
  clicked.current = (at) => {
    if (tool !== "cursor") return;
    const hit = drawings.find((d) => {
      const on = marks.current?.drawings.place(d.points);
      return on && distance(d.tool, on, at) <= 7;
    });
    setSelected(hit?.id ?? null);
  };

  useEffect(() => {
    const made = createChart(box.current!, {
      autoSize: true,
      layout: { background: { color: token("panel", "#ffffff") }, textColor: token("dim", "#555555"), fontSize: 13 },
      grid: { vertLines: { color: token("line-soft", "#eeeeee") }, horzLines: { color: token("line-soft", "#eeeeee") } },
      rightPriceScale: { borderColor: token("line", "#dddddd") },
      timeScale: { borderColor: token("line", "#dddddd"), rightOffset: 6, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const up = token("gain", "#0a7446"), down = token("loss", "#be2e27");
    const options = {
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const found = original(), prices = levelsNow.current.map((l) => l.price);
        if (!found || !prices.length) return found;
        return { ...found, priceRange: { minValue: Math.min(found.priceRange.minValue, ...prices), maxValue: Math.max(found.priceRange.maxValue, ...prices) } };
      },
    };
    const series = style === "line"
      ? made.addSeries(LineSeries, { ...options, color: token("accent", "#0b5f7a"), lineWidth: 2 })
      : made.addSeries(CandlestickSeries, { ...options, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false });
    made.subscribeCrosshairMove((e) => setHover(typeof e.time === "number" ? e.time : null));
    made.subscribeClick((e) => { if (e.point) clicked.current(e.point); });
    const layers = { drawings: new Drawings(), countdown: new Countdown() };
    series.attachPrimitive?.(layers.drawings);
    series.attachPrimitive?.(layers.countdown);
    marks.current = layers;
    chart.current = { chart: made, series };
    shown.current = "";
    return () => { chart.current = null; marks.current = null; made.remove(); };
  }, [style, theme]);

  // The library reads times as UTC, so they are moved to the exchange clock before it sees them.
  const times = bars.map((b) => Math.floor((b.at + offsetMs(b.at, venue)) / 1000) as UTCTimestamp);
  const reading = (hover != null && bars[times.indexOf(hover as UTCTimestamp)]) || last;

  useEffect(() => {
    const held = chart.current;
    if (!held) return;
    held.series.applyOptions({ priceFormat: { type: "price", precision: digits, minMove: 1 / 10 ** digits } });
    held.chart.timeScale().applyOptions({ timeVisible: tf < 1440 });
    if (style === "line") (held.series as ISeriesApi<"Line">).setData(bars.map((b, i) => ({ time: times[i], value: b.close })));
    else (held.series as ISeriesApi<"Candlestick">).setData(bars.map((b, i) => ({ time: times[i], open: b.open, high: b.high, low: b.low, close: b.close })));
    if (shown.current !== fit) {
      shown.current = fit;
      held.chart.priceScale("right").applyOptions({ autoScale: true });
      held.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars.length - 120), to: bars.length + 6 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `times` follows `bars`
  }, [bars, style, theme, fit, tf, venue, digits]);

  // The lines, with the one being placed, and the time left in the bar.
  const step = tf * 60_000;
  const preview = draft && tool !== "cursor" ? [{ id: "draft", tool, points: [draft.first, draft.to] } as Drawing] : [];
  useEffect(() => {
    marks.current?.drawings.set({
      drawings: [...drawings, ...preview], selected, times: bars.map((b) => b.at), step,
      ink: token("text", "#222222"), chosen: token("accent", "#0b5f7a"),
    });
  });
  const left = live ? barLeft(now, last.at, tf, venue) : null;
  useEffect(() => {
    marks.current?.countdown.set(left ? {
      price: last.close, text: left,
      back: token(last.close < last.open ? "loss" : "gain", "#555555"), ink: token("panel", "#ffffff"),
    } : null);
  }, [left, last.close, last.open, style, theme]);

  /** The time and price under the pointer. */
  const pointAt = (e: React.PointerEvent<HTMLDivElement>): Point | null => {
    const held = chart.current, x = held && scaleX(held.chart);
    if (!held || !x) return null;
    const box = e.currentTarget.getBoundingClientRect();
    const price = held.series.coordinateToPrice(e.clientY - box.top);
    if (price == null) return null;
    return { at: atOf(bars.map((b) => b.at), (e.clientX - box.left - x.zero) / x.step, step), price };
  };
  const place = (e: React.PointerEvent<HTMLDivElement>) => {
    const point = pointAt(e);
    if (!point || tool === "cursor") return;
    if (pointsNeeded(tool) === 2 && !draft) { setDraft({ first: point, to: point }); return; }
    keep([...drawings, { id: newId(), tool, points: draft ? [draft.first, point] : [point] }]);
    setDraft(null);
    setTool("cursor");
  };

  const key = levels.map((l) => `${l.label}:${l.price}`).join("|");
  useEffect(() => {
    const held = chart.current;
    if (!held) return;
    // On a phone the names would cover the candles, so only the price is shown there. The list below names them.
    const narrow = window.innerWidth < 640;
    const lines = levelsNow.current.map((l) => held.series.createPriceLine({
      price: l.price, title: narrow ? "" : l.label, color: token(l.strong ? "accent" : "mute", "#777777"),
      lineStyle: l.strong ? LineStyle.Solid : LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true,
    }));
    return () => { if (chart.current === held) for (const line of lines) held.series.removePriceLine(line); };
  }, [key, style, theme]);

  const reset = () => {
    const held = chart.current;
    if (!held) return;
    held.chart.priceScale("right").applyOptions({ autoScale: true });
    held.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars.length - 120), to: bars.length + 6 });
  };
  const change = reading.close - reading.open;
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="num text-[14.5px] text-dim">
          <span className="mr-3 font-medium text-text">{stamp(reading.at, venue, tf)}</span>
          O {price(reading.open)} · H {price(reading.high)} · L {price(reading.low)} · C <span className={change < 0 ? "text-loss" : "text-gain"}>{price(reading.close)}</span>
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-3">
          {live && now > 0 && <span className="num text-[14.5px] text-dim">Time now <b className="font-semibold text-text">{clockText(now, venue, true)}</b> {ZONES[venue]}</span>}
          <button type="button" className="btn btn-sm" onClick={reset}>Reset view</button>
        </span>
      </figcaption>
      <div className="flex h-[520px] w-full overflow-hidden rounded-[6px] border border-line max-lg:h-[380px]">
        {drawKey && (
          <div role="toolbar" aria-label="Drawing tools" aria-orientation="vertical" className="flex w-11 flex-none flex-col items-center gap-0.5 overflow-y-auto border-r border-line py-1">
            {TOOLS.map(([t, name]) => <ToolButton key={t} icon={t} label={name} on={tool === t} onClick={() => pick(t)} />)}
            <ToolButton icon="remove" label="Delete the selected drawing" disabled={!selected} onClick={removeSelected} />
            <ToolButton icon="clear" label="Delete all drawings" disabled={!drawings.length} onClick={() => { keep([]); setSelected(null); setDraft(null); }} />
          </div>
        )}
        <div className="relative min-w-0 flex-1">
          <div ref={box} role="img" aria-label={label} className="h-full w-full" />
          {tool !== "cursor" && (
            <div data-testid="draw-surface" className="absolute inset-0 z-10 cursor-crosshair touch-none"
              onPointerDown={place} onPointerMove={(e) => { if (!draft) return; const to = pointAt(e); if (to) setDraft({ first: draft.first, to }); }} />
          )}
        </div>
      </div>
      {levels.length > 0 && (
        <ul className="num flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-dim">
          {[...levels].sort((a, b) => b.price - a.price).map((l) => <li key={l.label}>{l.label} <b className="font-semibold text-text">{price(l.price)}</b></li>)}
        </ul>
      )}
      <p className="hint">
        {tool !== "cursor" ? (tool === "level" ? "Click the price for the line." : draft ? "Click the second point." : "Click the first point.")
          : <>Drag to move. Scroll or pinch to zoom. Drag the price scale to stretch it, and double click it to reset.{drawKey && " Drawings are saved on this device for this instrument."}</>}
      </p>
    </figure>
  );
}
