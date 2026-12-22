"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries, createChart, CrosshairMode, LineSeries, LineStyle,
  type IChartApi, type ISeriesApi, type UTCTimestamp,
} from "lightweight-charts";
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

/** The exchange clock, and how long the bar still forming has left. */
function Clock({ venue, tf, lastAt }: { venue: ChartVenue; tf: number; lastAt: number }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!now) return null;
  const left = tf < 1440 && barStart(now, tf, venue) === lastAt ? Math.max(0, Math.ceil((lastAt + tf * 60_000 - now) / 1000)) : null;
  return (
    <span className="num text-[14.5px] text-dim">
      Time now <b className="font-semibold text-text">{clockText(now, venue, true)}</b> {ZONES[venue]}
      {left != null && <> · this bar closes in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</>}
    </span>
  );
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

/**
 * Prices as candles or a line. Drag to move in time or price, use the wheel or pinch to zoom, drag the price
 * scale to stretch it, double click a scale to reset it. Every level is a line with its price on the scale.
 */
export function PriceChart({ bars, style, tf, venue, label, levels = [], fit, live, tall }: {
  bars: SessionBar[]; style: ChartStyle; tf: number; venue: ChartVenue; label: string;
  levels?: Level[];
  /** When this text changes the view goes back to the newest bars. */ fit: string;
  /** Shows the exchange clock. */ live?: boolean; tall?: boolean;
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
    chart.current = { chart: made, series };
    shown.current = "";
    return () => { chart.current = null; made.remove(); };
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
          {live && <Clock venue={venue} tf={tf} lastAt={last.at} />}
          <button type="button" className="btn btn-sm" onClick={reset}>Reset view</button>
        </span>
      </figcaption>
      <div ref={box} role="img" aria-label={label} className={`w-full overflow-hidden rounded-[6px] border border-line ${tall ? "h-[520px] max-lg:h-[380px]" : "h-[440px] max-lg:h-[340px]"}`} />
      {levels.length > 0 && (
        <ul className="num flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-dim">
          {[...levels].sort((a, b) => b.price - a.price).map((l) => <li key={l.label}>{l.label} <b className="font-semibold text-text">{price(l.price)}</b></li>)}
        </ul>
      )}
      <p className="hint">Drag to move. Scroll or pinch to zoom. Drag the price scale to stretch it, and double click it to reset.</p>
    </figure>
  );
}
