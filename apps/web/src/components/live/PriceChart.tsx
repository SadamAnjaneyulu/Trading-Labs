"use client";

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries, BarSeries, CandlestickSeries, createChart, CrosshairMode, HistogramSeries, LineSeries, LineStyle, PriceScaleMode,
  type IChartApi, type IPriceLine, type ISeriesApi, type SeriesType, type UTCTimestamp,
} from "lightweight-charts";
import {
  atOf, clicksNeeded, COLOURS, distance, dragPoint, DRAWN, finish, loadDrawings, logicalOf, saveDrawings, snap,
  type Drawing, type Point, type Shape, type Tool,
} from "@/lib/live/drawings";
import { adx, atr, bollinger, ema, heikinAshi, macd, rsi, sma, stochastic, supertrend, volumeProfile, vwap, type Profile } from "@/lib/live/indicators";
import { CHART_STYLES, SCALES, styleNames, type ChartStyle, type LayoutData, type Scale } from "@/lib/live/layouts";
import type { Alert } from "@/lib/live/alerts";
import { Boxes, type Box, Countdown, Drawings, scaleX, VolumeProfile } from "./chartPrimitives";
import { ChartSidebar } from "./chartSidebar";
import { IndicatorMenu, LayoutMenu, type Indicator, type Indicators } from "./chartMenus";
import { barStart, offsetMs, TIMEFRAMES, tfName, tfShort, ZONES, type ChartVenue } from "@/lib/live/candles";
import type { SessionBar } from "@/lib/live/sessionBars";

export const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : n < 10 ? 4 : 2 });

export type { ChartStyle };
export type Level = { price: number; label: string; strong?: boolean };

/** Line or candles and the timeframe, remembered in this browser. */
export function useChartChoice(key: string, timeframe: number, allowed: readonly number[] = TIMEFRAMES) {
  const [state, set] = useState<{ style: ChartStyle; tf: number }>({ style: "candles", tf: timeframe });
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (styleNames.includes(saved?.style) && allowed.includes(saved.tf)) set(saved);
    } catch { /* storage is blocked: keep the first choice */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once
  }, [key]);
  const save = (next: { style: ChartStyle; tf: number }) => {
    set(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* nothing to remember it in */ }
  };
  return {
    ...state, setStyle: (style: ChartStyle) => save({ ...state, style }), setTf: (tf: number) => save({ ...state, tf }),
    set: (next: { style: ChartStyle; tf: number }) => { if (allowed.includes(next.tf)) save(next); },
  };
}

const button = (on: boolean) => `h-8 cursor-pointer rounded-[4px] px-2 text-label sm:px-2.5 ${on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`;

export function ChartControls({ choice, allowed = TIMEFRAMES }: { choice: ReturnType<typeof useChartChoice>; allowed?: readonly number[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Timeframe" className="num flex flex-wrap rounded-[var(--r-ctl)] border border-line-strong p-0.5">
        {allowed.map((m) => <button key={m} type="button" title={tfName(m)} aria-pressed={choice.tf === m} onClick={() => choice.setTf(m)} className={button(choice.tf === m)}>{tfShort(m)}</button>)}
      </div>
      <select aria-label="Chart type" className="input !h-9 !w-auto !py-0 text-label" value={choice.style} onChange={(e) => choice.setStyle(e.target.value as ChartStyle)}>
        {CHART_STYLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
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

const newId = () => Math.random().toString(36).slice(2, 10);
const shares = (n: number) => (n >= 1e7 ? `${(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `${(n / 1e5).toFixed(2)} L` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toFixed(n < 10 ? 3 : 0));
const dayOfBar = (at: number, venue: ChartVenue) => new Date(at + offsetMs(at, venue)).toISOString().slice(0, 10);

type Lines = "vwap" | "up1" | "down1" | "up2" | "down2" | "fast" | "slow" | "bbUp" | "bbMid" | "bbDown" | "smaFast" | "smaSlow" | "trail";
const STUDIES = ["rsi", "atr", "macd", "stoch", "adx"] as const;
type Study = (typeof STUDIES)[number];
type Part = { histogram?: boolean; title: string; color: string; data: { time: UTCTimestamp; value: number; color?: string }[] };
type Held = {
  chart: IChartApi; series: ISeriesApi<SeriesType>; volume: ISeriesApi<"Histogram">; lines: Record<Lines, ISeriesApi<"Line">>;
  /** Studies drawn in a pane of their own under the prices, made when switched on. */
  panes: Partial<Record<Study, ISeriesApi<SeriesType>[]>>;
  /** A second instrument's line, and the last traded price under averaged candles. */
  other?: ISeriesApi<"Line">; lastLine?: IPriceLine;
};
const PANE0: readonly Lines[] = ["vwap", "up1", "down1", "up2", "down2", "fast", "slow", "bbUp", "bbMid", "bbDown", "smaFast", "smaSlow", "trail"];
const SCALE_KEY = "tl-scale";
type Drag = { id: string; index: number | null; logical: number; price: number; original: Drawing; before: Drawing[]; after: Drawing[] | null };

/** What is worked out from volume: VWAP along the session, this session's profile and the session before. */
function study(fine: SessionBar[], venue: ChartVenue) {
  const days = [...new Set(fine.map((b) => dayOfBar(b.at, venue)))];
  const of = (day: string | undefined) => (day ? fine.filter((b) => dayOfBar(b.at, venue) === day) : []);
  const today = of(days.at(-1)), before = of(days.at(-2));
  return { points: vwap(fine, (at) => dayOfBar(at, venue)), profile: volumeProfile(today), before, earlier: volumeProfile(before) };
}

/** The levels the session before left behind. They are finished, so they do not move. */
function previousLevels(before: SessionBar[], earlier: Profile | null): Level[] {
  if (!before.length) return [];
  return [
    { label: "Prev high", price: Math.max(...before.map((b) => b.high)) },
    { label: "Prev low", price: Math.min(...before.map((b) => b.low)) },
    { label: "Prev close", price: before.at(-1)!.close },
    ...(earlier ? [{ label: "Prev POC", price: earlier.poc }, { label: "Prev VAH", price: earlier.vah }, { label: "Prev VAL", price: earlier.val }] : []),
  ];
}

/**
 * Prices as candles or a line, with volume, VWAP and a volume profile, drawing tools down the side and saved layouts.
 * Drag to move in time or price, use the wheel or pinch to zoom, drag the price scale to stretch it, double click a
 * scale to reset it. Every level is a line with its price on the scale.
 */
export function PriceChart({ bars, fine, style, tf, venue, label, levels = [], boxes, fit, live, drawKey, controls, extras, indicators, flip, volumeNote, layout, compare, alerts = [], mirror, compact, short }: {
  bars: SessionBar[]; style: ChartStyle; tf: number; venue: ChartVenue; label: string;
  /** The finest bars held, for VWAP and the volume profile. The drawn bars are used when absent. */ fine?: SessionBar[];
  levels?: Level[];
  /** Ranges fixed for stretches of time. */ boxes?: Box[];
  /** When this text changes the view goes back to the newest bars. */ fit: string;
  /** Shows the exchange clock and the time left in the bar. */ live?: boolean;
  /** Names the instrument whose drawings these are. Without it there are no drawing tools. */ drawKey?: string;
  /** Timeframe and chart type, shown first in the chart's own bar. */ controls?: React.ReactNode;
  /** A second row in that bar. */ extras?: React.ReactNode;
  indicators?: Indicators; flip?: (name: Indicator) => void;
  /** Where the volume comes from, or why there is none. */ volumeNote?: string;
  /** The parts of a saved layout the page holds. Without it there is no Layouts menu. */
  layout?: { read: () => Pick<LayoutData, "tf" | "style" | "indicators" | "overlays" | "split" | "tfs">; apply: (data: LayoutData) => void };
  /** A second instrument on the same clock, drawn as a line. The scale then shows percent. */ compare?: { name: string; bars: SessionBar[] };
  /** Price alerts, drawn until they are reached. */ alerts?: Alert[];
  /** Shows this instrument's drawings without the tools, for the charts beside the main one. */ mirror?: string;
  /** A smaller chart with no notes under it. */ compact?: boolean;
  /** Less tall, for the main chart when others are beside it. */ short?: boolean;
}) {
  const frame = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<Held | null>(null);
  const shown = useRef("");
  const levelsNow = useRef<Level[]>(levels);
  levelsNow.current = levels;
  const boxesNow = useRef<Box[] | undefined>(boxes);
  boxesNow.current = boxes;
  const [hover, setHover] = useState<number | null>(null);
  const theme = useColours();
  const last = bars.at(-1)!;
  const digits = last.close < 1 ? 6 : last.close < 10 ? 4 : 2;
  const now = useNow();
  const step = tf * 60_000;
  const at = bars.map((b) => b.at);

  // ------------------------------------------------------------ drawings
  const [tool, setTool] = useState<Tool>("cursor");
  const [kept, setKept] = useState<{ key: string; list: Drawing[] }>({ key: "", list: [] });
  const [history, setHistory] = useState<Drawing[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [clicks, setClicks] = useState<Point[]>([]);
  const [pointer, setPointer] = useState<Point | null>(null);
  const [writing, setWriting] = useState<{ point: Point; x: number; y: number; text: string } | null>(null);
  const [mode, setMode] = useState({ magnet: false, locked: false, hidden: false });
  const marks = useRef<{ drawings: Drawings; countdown: Countdown; profile: VolumeProfile; boxes: Boxes } | null>(null);
  const drag = useRef<Drag | null>(null);
  const drawings = drawKey && kept.key === drawKey ? kept.list : [];
  const [mirrored, setMirrored] = useState<Drawing[]>([]);
  useEffect(() => {
    if (!mirror) return;
    const read = () => setMirrored(loadDrawings(mirror));
    read();
    window.addEventListener(DRAWN, read);
    return () => window.removeEventListener(DRAWN, read);
  }, [mirror]);
  const stroke = useRef<{ points: Point[]; xy: { x: number; y: number } } | null>(null);
  const [scale, setScale] = useState<Scale>("price");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SCALE_KEY);
      if (SCALES.some(([v]) => v === saved)) setScale(saved as Scale);
    } catch { /* storage is blocked: keep prices */ }
  }, []);
  const pickScale = (next: Scale) => { setScale(next); try { localStorage.setItem(SCALE_KEY, next); } catch { /* nothing to remember it in */ } };
  const shownScale: Scale = compare ? "percent" : scale;
  /** The first bar on screen, which percentages are counted from. */
  const [first, setFirst] = useState(0);
  useEffect(() => {
    setKept({ key: drawKey ?? "", list: drawKey ? loadDrawings(drawKey) : [] });
    setHistory([]);
    setSelected(null);
    setClicks([]);
    setWriting(null);
    setTool("cursor");
  }, [drawKey]);
  const show = (list: Drawing[]) => { if (drawKey) { setKept({ key: drawKey, list }); saveDrawings(drawKey, list); } };
  const keep = (list: Drawing[], before = drawings) => { setHistory((old) => [...old.slice(-49), before]); show(list); };
  const pick = (next: Tool) => { stroke.current = null; setTool(next); setClicks([]); setWriting(null); setSelected(null); if (next !== "cursor") setMode((m) => ({ ...m, hidden: false })); };
  const removeSelected = () => { keep(drawings.filter((d) => d.id !== selected)); setSelected(null); };
  const undo = () => {
    const before = history.at(-1);
    if (!before) return;
    setHistory(history.slice(0, -1));
    setSelected(null);
    show(before);
  };
  useEffect(() => {
    if (!drawKey) return;
    const press = (e: KeyboardEvent) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as Element).tagName)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selected && !mode.locked) removeSelected();
      else if (e.key === "Escape") pick("cursor");
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && history.length) { e.preventDefault(); undo(); }
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });

  /** The pointer as a place on the price pane, a bar number and a price. */
  const under = (e: React.PointerEvent) => {
    const held = chart.current, x = held && scaleX(held.chart);
    if (!held || !x || !box.current) return null;
    const rect = box.current.getBoundingClientRect();
    const xy = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const price = held.series.coordinateToPrice(xy.y);
    if (price == null) return null;
    return { xy, logical: (xy.x - x.zero) / x.step, price: price as number };
  };
  const pointAt = (e: React.PointerEvent): Point | null => {
    const p = under(e);
    if (!p) return null;
    const bar = bars[Math.round(p.logical)];
    return { at: atOf(at, p.logical, step), price: mode.magnet && bar && tool !== "brush" ? snap(bar, p.price) : p.price };
  };
  const add = (tool: Shape, points: Point[], text?: string) => {
    const made: Drawing = { id: newId(), tool, points: finish(tool, points), ...(tool === "text" ? { text } : { color: COLOURS[0] }) };
    keep([...drawings, made]);
    setSelected(made.id);
    setClicks([]);
    setTool("cursor");
  };
  const place = (e: React.PointerEvent) => {
    const point = pointAt(e), seen = under(e);
    if (!point || !seen || tool === "cursor") return;
    e.preventDefault();
    if (tool === "text") { setWriting({ point, ...seen.xy, text: "" }); return; }
    if (tool === "brush") {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      stroke.current = { points: [point], xy: seen.xy };
      setClicks([point]);
      return;
    }
    const next = [...clicks, point];
    if (next.length >= clicksNeeded(tool)) add(tool, next);
    else { setClicks(next); setPointer(point); }
  };
  const written = () => {
    if (writing?.text.trim()) add("text", [writing.point], writing.text.trim().slice(0, 80));
    else setTool("cursor");
    setWriting(null);
  };

  // With the pointer tool, a press on a drawing selects it and drags it, or one of its handles.
  const hold = (on: boolean) => chart.current?.chart.applyOptions({ handleScroll: !on, handleScale: !on });
  const grab = (e: React.PointerEvent) => {
    if (tool !== "cursor" || mode.hidden || !drawings.length || !box.current?.contains(e.target as Node)) return;
    const p = under(e);
    if (!p) return;
    let found: { d: Drawing; index: number | null } | null = null;
    for (const d of [...drawings].reverse()) {
      const on = marks.current?.drawings.place(d.points);
      if (!on) continue;
      const index = on.findIndex((h) => Math.hypot(h.x - p.xy.x, h.y - p.xy.y) <= 9);
      // A freehand stroke is moved whole; its points are not handles.
      if (index >= 0 || distance(d.tool, on, p.xy) <= 8) { found = { d, index: index >= 0 && d.tool !== "brush" ? index : null }; break; }
    }
    setSelected(found?.d.id ?? null);
    if (!found || mode.locked) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    hold(true);
    drag.current = { id: found.d.id, index: found.index, logical: p.logical, price: p.price, original: found.d, before: drawings, after: null };
  };
  const move = (e: React.PointerEvent) => {
    const drawing = stroke.current;
    if (drawing) {
      const point = pointAt(e), seen = under(e);
      if (!point || !seen || Math.hypot(seen.xy.x - drawing.xy.x, seen.xy.y - drawing.xy.y) < 3) return;
      drawing.xy = seen.xy;
      drawing.points.push(point);
      setClicks([...drawing.points]);
      return;
    }
    if (tool !== "cursor") { if (clicks.length) setPointer(pointAt(e)); return; }
    const held = drag.current, p = held && under(e);
    if (!held || !p) return;
    const shift = p.logical - held.logical, lift = p.price - held.price;
    const next = held.index != null ? dragPoint(held.original, held.index, pointAt(e)!)
      : { ...held.original, points: held.original.points.map((q) => ({ at: atOf(at, logicalOf(at, q.at, step) + shift, step), price: q.price + lift })) };
    held.after = held.before.map((d) => (d.id === held.id ? next : d));
    setKept((old) => ({ ...old, list: held.after! }));
  };
  const drop = () => {
    const drawing = stroke.current;
    if (drawing) {
      stroke.current = null;
      if (drawing.points.length > 1) add("brush", drawing.points);
      else setClicks([]);
      return;
    }
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    hold(false);
    if (held.after) keep(held.after, held.before);
  };

  // ------------------------------------------------------------ the chart
  useEffect(() => {
    const made = createChart(box.current!, {
      autoSize: true,
      layout: {
        background: { color: token("panel", "#ffffff") }, textColor: token("dim", "#555555"), fontSize: 12,
        // axis prices and times in the figure face, as in the tables
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-figure").trim() || "ui-monospace, monospace",
      },
      grid: { vertLines: { color: token("line-soft", "#eeeeee") }, horzLines: { color: token("line-soft", "#eeeeee") } },
      rightPriceScale: { borderColor: token("line", "#dddddd") },
      timeScale: { borderColor: token("line", "#dddddd"), rightOffset: 6, secondsVisible: false },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: token("mute", "#777777"), labelBackgroundColor: token("text", "#222222") },
        horzLine: { color: token("mute", "#777777"), labelBackgroundColor: token("text", "#222222") },
      },
    });
    const up = token("gain", "#0a7446"), down = token("loss", "#be2e27");
    const options = {
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const newest = boxesNow.current?.at(-1);              // the running box must be on screen
        const found = original(), prices = [...levelsNow.current.map((l) => l.price), ...(newest ? [newest.outerLow, newest.outerHigh] : [])];
        if (!found || !prices.length) return found;
        return { ...found, priceRange: { minValue: Math.min(found.priceRange.minValue, ...prices), maxValue: Math.max(found.priceRange.maxValue, ...prices) } };
      },
    };
    const accent = token("accent", "#141518");
    const candles = { ...options, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false };
    const series: ISeriesApi<SeriesType> = style === "line" ? made.addSeries(LineSeries, { ...options, color: accent, lineWidth: 2 })
      : style === "area" ? made.addSeries(AreaSeries, { ...options, lineColor: accent, topColor: accent + "40", bottomColor: accent + "05", lineWidth: 2 })
      : style === "bars" ? made.addSeries(BarSeries, { ...options, upColor: up, downColor: down, thinBars: false })
      : style === "hollow" ? made.addSeries(CandlestickSeries, { ...candles, upColor: token("panel", "#ffffff"), borderVisible: true, borderUpColor: up, borderDownColor: down })
      // Averaged candles close at a price that never traded, so the library's last price label is not used on them.
      : made.addSeries(CandlestickSeries, style === "heikin" ? { ...candles, lastValueVisible: false, priceLineVisible: false } : candles);
    const volume = made.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    made.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const line = (color: string, width: 1 | 2, dashed = false, title = "") => made.addSeries(LineSeries, {
      color, lineWidth: width, lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid, title,
      priceLineVisible: false, lastValueVisible: !!title, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null,
    });
    const gold = token("second", "#9e5406"), band = token("line-strong", "#b4c1c7"), calm = token("calm", "#8b8e94"), storm = token("storm", "#c77a12");
    const lines = {
      vwap: line(gold, 2, false, "VWAP"), up1: line(band, 1), down1: line(band, 1), up2: line(band, 1, true), down2: line(band, 1, true),
      fast: line(calm, 1), slow: line(storm, 1),
      bbUp: line(band, 1), bbMid: line(calm, 1, true), bbDown: line(band, 1),
      smaFast: line(token("accent", "#141518"), 1), smaSlow: line(token("dim", "#555555"), 1), trail: line(token("gain", "#0a7446"), 2),
    };
    made.subscribeCrosshairMove((e) => setHover(typeof e.time === "number" ? e.time : null));
    made.timeScale().subscribeVisibleLogicalRangeChange?.((range) => { if (range) setFirst(Math.max(0, Math.ceil(range.from))); });
    const layers = { drawings: new Drawings(), countdown: new Countdown(), profile: new VolumeProfile(), boxes: new Boxes() };
    series.attachPrimitive?.(layers.boxes);
    series.attachPrimitive?.(layers.profile);
    series.attachPrimitive?.(layers.drawings);
    series.attachPrimitive?.(layers.countdown);
    marks.current = layers;
    chart.current = { chart: made, series, volume, lines, panes: {} };
    shown.current = "";
    return () => { chart.current = null; marks.current = null; made.remove(); };
  }, [style, theme]);

  // The library reads times as UTC, so they are moved to the exchange clock before it sees them.
  const times = bars.map((b) => Math.floor((b.at + offsetMs(b.at, venue)) / 1000) as UTCTimestamp);
  const found = hover == null ? -1 : times.indexOf(hover as UTCTimestamp);
  const reading = found >= 0 ? bars[found] : last;

  const studied = indicators && tf < 1440 ? study(fine ?? bars, venue) : null;
  const hasVolume = bars.some((b) => (b.volume ?? 0) > 0);
  // VWAP at the end of each drawn bar.
  const along: ({ vwap: number; sd: number; day: string } | undefined)[] = new Array(bars.length);
  if (studied) {
    let j = 0;
    const points = studied.points;
    for (let i = 0; i < bars.length; i++) {
      const end = bars[i + 1]?.at ?? Infinity;
      while (j < points.length && points[j].at < bars[i].at) j++;
      while (j < points.length && points[j].at < end) along[i] = points[j++];
    }
  }

  useEffect(() => {
    const held = chart.current;
    if (!held) return;
    held.chart.timeScale().applyOptions({ timeVisible: tf < 1440 });
    if (style === "line" || style === "area") (held.series as ISeriesApi<"Line">).setData(bars.map((b, i) => ({ time: times[i], value: b.close })));
    else (held.series as ISeriesApi<"Candlestick">).setData((style === "heikin" ? heikinAshi(bars) : bars).map((b, i) => ({ time: times[i], open: b.open, high: b.high, low: b.low, close: b.close })));
    if (style === "heikin") {
      const at = { price: last.close, color: token(last.close < last.open ? "loss" : "gain", "#555555"), title: "Last traded" };
      if (held.lastLine) held.lastLine.applyOptions(at);
      else held.lastLine = held.series.createPriceLine({ ...at, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: true });
    }

    const withVolume = !!indicators?.volume && hasVolume;
    const up = token("gain", "#0a7446"), down = token("loss", "#be2e27");
    held.volume.setData(withVolume ? bars.map((b, i) => ({ time: times[i], value: b.volume ?? 0, color: (b.close < b.open ? down : up) + "66" })) : []);
    held.series.priceScale().applyOptions({ scaleMargins: { top: 0.14, bottom: withVolume ? 0.2 : 0.06 } });

    const sessions = (value: (i: number) => number | undefined, color: string) => bars.flatMap((_, i) => {
      const v = value(i);
      if (v == null) return [];
      // A point's colour paints the stretch to the next one, so the last point of a session is not joined to the next.
      return [{ time: times[i], value: v, color: along[i + 1] && along[i + 1]!.day !== along[i]!.day ? "transparent" : color }];
    });
    const deviation = (k: number) => sessions((i) => (indicators?.bands && along[i] ? along[i]!.vwap + k * along[i]!.sd : undefined), token("line-strong", "#b4c1c7"));
    held.lines.vwap.setData(sessions((i) => (indicators?.vwap ? along[i]?.vwap : undefined), token("second", "#9e5406")));
    held.lines.up1.setData(deviation(1));
    held.lines.down1.setData(deviation(-1));
    held.lines.up2.setData(deviation(2));
    held.lines.down2.setData(deviation(-2));
    const closes = bars.map((b) => b.close);
    for (const [name, length] of [["fast", 9], ["slow", 21]] as const) {
      held.lines[name].setData(indicators?.ema ? ema(closes, length).map((value, i) => ({ time: times[i], value })) : []);
    }
    const bands = indicators?.bollinger ? bollinger(closes, 20, 2) : [];
    for (const [name, part] of [["bbUp", "up"], ["bbMid", "mid"], ["bbDown", "down"]] as const) {
      held.lines[name].setData(bands.flatMap((b, i) => (b[part] == null ? [] : [{ time: times[i], value: b[part]! }])));
    }
    for (const [name, length] of [["smaFast", 20], ["smaSlow", 50]] as const) {
      held.lines[name].setData(indicators?.sma ? sma(closes, length).flatMap((v, i) => (v == null ? [] : [{ time: times[i], value: v }])) : []);
    }
    const trail = indicators?.supertrend ? supertrend(bars, 10, 3) : [];
    held.lines.trail.setData(trail.flatMap((p, i) => (p == null ? [] : [{
      time: times[i], value: p.value,
      // As with the sessions above, the stretch across a change of side is not painted.
      color: trail[i + 1] && trail[i + 1]!.up !== p.up ? "transparent" : token(p.up ? "gain" : "loss", "#555555"),
    }])));

    // Each study under the prices has a pane of its own while it is on; an emptied pane is taken away.
    const points = (values: (number | undefined)[], color?: (v: number) => string) =>
      values.flatMap((v, i) => (v == null ? [] : [{ time: times[i], value: v, ...(color ? { color: color(v) } : {}) }]));
    const second = token("second", "#9e5406"), calm = token("calm", "#8b8e94"), accent = token("accent", "#141518");
    const wanted: Record<Study, (() => Part[]) | null> = {
      rsi: indicators?.rsi ? () => [{ title: "RSI", color: second, data: points(rsi(closes, 14)) }] : null,
      atr: indicators?.atr ? () => [{ title: "ATR", color: calm, data: points(atr(bars, 14)) }] : null,
      macd: indicators?.macd ? () => {
        const found = macd(closes);
        return [
          { histogram: true, title: "", color: calm, data: points(found.map((m) => m.hist), (v) => (v < 0 ? down : up) + "88") },
          { title: "MACD", color: accent, data: points(found.map((m) => m.macd)) },
          { title: "Signal", color: second, data: points(found.map((m) => m.signal)) },
        ];
      } : null,
      stoch: indicators?.stoch ? () => {
        const found = stochastic(bars);
        return [{ title: "%K", color: accent, data: points(found.map((x) => x.k)) }, { title: "%D", color: second, data: points(found.map((x) => x.d)) }];
      } : null,
      adx: indicators?.adx ? () => {
        const found = adx(bars);
        return [
          { title: "ADX", color: accent, data: points(found.map((x) => x.adx)) },
          { title: "+DI", color: up, data: points(found.map((x) => x.plus)) },
          { title: "−DI", color: down, data: points(found.map((x) => x.minus)) },
        ];
      } : null,
    };
    let removed = false;
    for (const name of STUDIES) {
      const have = held.panes[name];
      if (!wanted[name] && have) { for (const s of have) held.chart.removeSeries(s); delete held.panes[name]; removed = true; }
    }
    if (removed) for (const pane of [...held.chart.panes()].reverse()) if (pane.paneIndex() > 0 && !pane.getSeries().length) held.chart.removePane(pane.paneIndex());
    let added = false;
    for (const name of STUDIES) {
      const parts = wanted[name]?.();
      if (!parts) continue;
      if (!held.panes[name]) {
        const where = held.chart.panes().length;
        held.panes[name] = parts.map((p) => p.histogram
          ? held.chart.addSeries(HistogramSeries, { color: p.color, priceLineVisible: false, lastValueVisible: false }, where)
          : held.chart.addSeries(LineSeries, { color: p.color, lineWidth: 1, title: p.title, priceLineVisible: false, crosshairMarkerVisible: false }, where));
        added = true;
      }
      held.panes[name]!.forEach((s, i) => (s as ISeriesApi<"Line">).setData(parts[i].data));
    }
    if (added || removed) held.chart.panes().forEach((pane, i) => pane.setStretchFactor(i === 0 ? 3 : 1));
    marks.current?.profile.set(indicators?.profile && studied?.profile ? {
      profile: studied.profile, inArea: token("accent", "#141518"), outside: token("mute", "#5a6c76"), busiest: token("second", "#9e5406"),
    } : null);

    if (shown.current !== fit) {
      shown.current = fit;
      held.chart.priceScale("right").applyOptions({ autoScale: true });
      held.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars.length - 120), to: bars.length + 6 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `times` and `studied` follow `bars` and `fine`
  }, [bars, fine, style, theme, fit, tf, venue, digits, indicators]);

  // Percent is counted from the first bar on screen. The library's own percent scale would count every line from
  // its own first value, which moves averages and levels away from the prices, so only the labels are changed here
  // and the second instrument is drawn in this one's prices.
  const from = Math.min(first, bars.length - 1);
  const base = shownScale === "percent" ? bars[from].close : 0;
  useEffect(() => {
    const held = chart.current;
    if (!held) return;
    held.chart.priceScale("right").applyOptions({ mode: shownScale === "log" ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
    const format = base
      ? { type: "custom" as const, minMove: 1 / 10 ** digits, formatter: (p: number) => `${p > base ? "+" : ""}${((p / base - 1) * 100).toFixed(2)}%` }
      : { type: "price" as const, precision: digits, minMove: 1 / 10 ** digits };
    for (const series of [held.series, ...PANE0.map((name) => held.lines[name])]) series.applyOptions({ priceFormat: format });

    const theirs = new Map(compare?.bars.map((b) => [b.at, b.close]));
    // The first bar on screen that both have is where the two lines meet.
    const meet = bars.findIndex((b, i) => i >= from && theirs.has(b.at));
    if (!compare || meet < 0) {
      if (held.other) { held.chart.removeSeries(held.other); held.other = undefined; }
      return;
    }
    const factor = bars[meet].close / theirs.get(bars[meet].at)!;
    held.other ??= held.chart.addSeries(LineSeries, { color: token("text", "#12232c"), lineWidth: 2, priceLineVisible: false, autoscaleInfoProvider: () => null });
    held.other.applyOptions({ title: compare.name, priceFormat: format });
    held.other.setData(bars.flatMap((b, i) => (theirs.has(b.at) ? [{ time: times[i], value: theirs.get(b.at)! * factor }] : [])));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `times` follows `bars`
  }, [bars, base, from, shownScale, digits, style, theme, compare?.bars, compare?.name]);

  // The drawings, with the one being placed, and the time left in the bar.
  const preview: Drawing[] = [];
  if (tool === "brush") {
    if (clicks.length > 1) preview.push({ id: "draft", tool, points: clicks, color: COLOURS[0] });
  } else if (tool !== "cursor" && tool !== "text" && clicks.length && pointer) {
    const points = [...clicks, pointer];
    if (points.length === clicksNeeded(tool)) preview.push({ id: "draft", tool, points: finish(tool, points), color: COLOURS[0] });
    else preview.push({ id: "draft", tool: "trend", points, color: COLOURS[0] });
  }
  useEffect(() => {
    marks.current?.drawings.set({
      drawings: mirror ? mirrored : mode.hidden ? [] : [...drawings, ...preview], selected, times: at, step,
      ink: token("text", "#222222"), gain: token("gain", "#0a7446"), loss: token("loss", "#be2e27"),
    });
  });
  useEffect(() => {
    marks.current?.boxes.set({ boxes: boxes ?? [], times: at, step, colour: token("accent", "#141518") });
  });
  const left = live ? barLeft(now, last.at, tf, venue) : null;
  useEffect(() => {
    marks.current?.countdown.set(left ? {
      price: last.close, text: left,
      back: token(last.close < last.open ? "loss" : "gain", "#555555"), ink: token("panel", "#ffffff"),
    } : null);
  }, [left, last.close, last.open, style, theme]);

  const behind = indicators?.previous && studied ? previousLevels(studied.before, studied.earlier) : [];
  const waiting = alerts.filter((a) => !a.hit);
  const key = [...levels, ...behind].map((l) => `${l.label}:${l.price}`).concat(waiting.map((a) => `alert:${a.price}`)).join("|");
  useEffect(() => {
    const held = chart.current;
    if (!held) return;
    // On a phone the names would cover the candles, so only the price is shown there. The list below names them.
    const narrow = window.innerWidth < 640;
    const lines = [
      ...levelsNow.current.map((l) => held.series.createPriceLine({
        price: l.price, title: narrow ? "" : l.label, color: token(l.strong ? "accent" : "mute", "#777777"),
        lineStyle: l.strong ? LineStyle.Solid : LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true,
      })),
      ...behind.map((l) => held.series.createPriceLine({
        price: l.price, title: narrow ? "" : l.label, color: token("line-strong", "#999999"), lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false,
      })),
      ...waiting.map((a) => held.series.createPriceLine({
        price: a.price, title: narrow ? "" : "Alert", color: token("caution", "#8a5a00"), lineStyle: LineStyle.Dashed, lineWidth: 2, axisLabelVisible: true,
      })),
    ];
    return () => { if (chart.current === held) for (const line of lines) held.series.removePriceLine(line); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names every line
  }, [key, style, theme]);

  const reset = () => {
    const held = chart.current;
    if (!held) return;
    held.chart.priceScale("right").applyOptions({ autoScale: true });
    held.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars.length - 120), to: bars.length + 6 });
  };
  const full = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen?.();
  };
  const read = (): LayoutData => ({ ...layout!.read(), instrument: drawKey ?? "", drawings, scale });
  const apply = (data: LayoutData) => {
    layout!.apply(data);
    pickScale(data.scale ?? "price");
    if (data.instrument === drawKey) { keep(data.drawings); setSelected(null); }
  };

  const change = reading.close - reading.open;
  const here = along[found >= 0 ? found : bars.length - 1];
  const chosen = drawings.find((d) => d.id === selected);
  const overlays: [string, number | undefined][] = [];
  const at_ = found >= 0 ? found : bars.length - 1;
  if (indicators?.ema) for (const n of [9, 21]) overlays.push([`EMA ${n}`, ema(bars.map((b) => b.close), n)[at_]]);
  if (indicators?.sma) for (const n of [20, 50]) overlays.push([`SMA ${n}`, sma(bars.map((b) => b.close), n)[at_]]);
  if (indicators?.supertrend) overlays.push(["Supertrend", supertrend(bars, 10, 3)[at_]?.value]);
  const panes = indicators ? STUDIES.filter((name) => indicators[name]).length : 0;
  const hint = tool === "cursor" ? null : tool === "brush" ? "Press and drag to draw." : tool === "level" || tool === "vline" || tool === "text" ? "Click the chart to place it."
    : tool === "long" || tool === "short" ? (clicks.length ? "Now click the stop." : "Click the entry price.")
    : clicks.length ? `Click point ${clicks.length + 1}.` : "Click the first point.";
  return (
    <figure ref={frame} className={`${compact ? "flex flex-1 flex-col " : ""}group/chart min-w-0 overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel [&:fullscreen]:flex [&:fullscreen]:flex-col [&:fullscreen]:rounded-none`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-desk px-2 py-1.5">
        {controls}
        {indicators && flip && <IndicatorMenu on={indicators} flip={flip} />}
        {!compact && (
          <div role="group" aria-label="Price scale" className="num flex rounded-[var(--r-ctl)] border border-line-strong p-0.5">
            {SCALES.map(([value, name]) => <button key={value} type="button" aria-pressed={shownScale === value} disabled={!!compare}
              title={compare ? "Comparing needs the percent scale" : `${name === "%" ? "Percent" : name} scale`} onClick={() => pickScale(value)} className={button(shownScale === value)}>{name}</button>)}
          </div>
        )}
        {layout && <LayoutMenu current={read} apply={apply} />}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {live && now > 0 && <span className="num text-caption text-dim max-sm:hidden">{clockText(now, venue, true)} {ZONES[venue]}</span>}
          <button type="button" className="btn btn-sm" onClick={reset}>Reset view</button>
          {!compact && <button type="button" className="btn btn-sm max-sm:hidden" onClick={full}>Full screen</button>}
        </span>
        {extras && <div className="w-full border-t border-line pt-1.5">{extras}</div>}
      </div>
      <div style={{ "--panes": `${Math.max(0, panes - 1) * 90}px` } as React.CSSProperties}
        className={`flex w-full group-[:fullscreen]/chart:h-auto group-[:fullscreen]/chart:flex-1 ${compact ? "min-h-[calc(420px+var(--panes))] flex-1" : short ? "h-[calc(420px+var(--panes))]" : "h-[calc(620px+var(--panes))] max-lg:h-[calc(440px+var(--panes))]"}`}>
        {drawKey && (
          <ChartSidebar tool={tool} pick={pick} {...mode} toggle={(which) => setMode((m) => ({ ...m, [which]: !m[which] }))}
            canUndo={history.length > 0} undo={undo} selected={!!selected && !mode.locked} remove={removeSelected}
            count={drawings.length} clear={() => { keep([]); setSelected(null); setClicks([]); }} />
        )}
        <div className="relative min-w-0 flex-1" onPointerDownCapture={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
          {/* Beside another chart this one fills the row, so it is taken out of the flow and cannot push the row taller. */}
          <div ref={box} role="img" aria-label={label} className={compact ? "absolute inset-0" : "h-full w-full"} />
          <div className="num pointer-events-none absolute left-2 top-1.5 z-[5] max-w-[calc(100%-90px)] space-y-0.5 text-caption text-dim">
            <p>
              <span className="mr-2 hidden font-semibold text-text sm:inline">{stamp(reading.at, venue, tf)}</span>
              O {price(reading.open)} · H {price(reading.high)} · L {price(reading.low)} · C <span className={change < 0 ? "text-loss" : "text-gain"}>{price(reading.close)}</span>
              {hasVolume && reading.volume ? <> · Vol {shares(reading.volume)}</> : null}
            </p>
            {!compact && !short && overlays.length > 0 && (
              <p>{overlays.map(([name, value]) => <span key={name} className="mr-3">{name} <b className="font-semibold text-text">{value == null ? "—" : price(value)}</b></span>)}</p>
            )}
            {style === "heikin" && <p>Heikin Ashi candles are averages. O H L C are the traded prices.</p>}
            {!compact && !short && indicators && (indicators.vwap || indicators.profile) && (
              <p>
                {indicators.vwap && here && <span className="mr-3">VWAP <b className="font-semibold text-second">{price(here.vwap)}</b></span>}
                {indicators.profile && studied?.profile && <span>Profile so far: POC <b className="font-semibold text-text">{price(studied.profile.poc)}</b><span className="hidden sm:inline"> · VAH {price(studied.profile.vah)} · VAL {price(studied.profile.val)}</span></span>}
              </p>
            )}
          </div>
          {tool !== "cursor" && (
            <div data-testid="draw-surface" className="absolute inset-0 z-10 cursor-crosshair touch-none" onPointerDown={place} />
          )}
          {hint && <p role="status" className="pointer-events-none absolute bottom-10 left-1/2 z-20 -translate-x-1/2 rounded-[var(--r-ctl)] bg-accent px-3 py-1 text-caption font-medium text-on-accent">{hint}</p>}
          {writing && (
            <form className="absolute z-20" style={{ left: writing.x, top: writing.y - 16 }} onSubmit={(e) => { e.preventDefault(); written(); }}>
              <input autoFocus aria-label="Note text" className="input w-[220px]" maxLength={80} value={writing.text}
                onChange={(e) => setWriting({ ...writing, text: e.target.value })} onBlur={written}
                onKeyDown={(e) => { if (e.key === "Escape") { setWriting(null); setTool("cursor"); } }} />
            </form>
          )}
          {chosen && !mode.hidden && !mode.locked && chosen.tool !== "long" && chosen.tool !== "short" && chosen.tool !== "ruler" && (
            <div role="group" aria-label="Drawing colour" className="absolute right-20 top-1.5 z-20 flex items-center gap-1 rounded-[var(--r-pane)] border border-line-strong bg-panel p-1 shadow">
              {COLOURS.map((c) => <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={chosen.color === c} style={{ background: c }}
                className={`h-5 w-5 cursor-pointer rounded-full ${chosen.color === c ? "ring-2 ring-text ring-offset-1 ring-offset-panel" : ""}`}
                onClick={() => keep(drawings.map((d) => (d.id === chosen.id ? { ...d, color: c } : d)))} />)}
            </div>
          )}
        </div>
      </div>
      {!compact && <div className="space-y-1 border-t border-line px-3 py-2">
        {levels.length > 0 && (
          <ul className="num flex flex-wrap gap-x-5 gap-y-1 text-label text-dim">
            {[...levels].sort((a, b) => b.price - a.price).map((l) => <li key={l.label}>{l.label} <b className="font-semibold text-text">{price(l.price)}</b></li>)}
          </ul>
        )}
        {volumeNote && <p className="hint">{volumeNote}</p>}
        <p className="hint">Drag to move. Scroll or pinch to zoom. Drag the price scale to stretch it, and double click it to reset.{drawKey && " Drawings are kept on this device; save a layout to keep them with your account."}</p>
      </div>}
    </figure>
  );
}
