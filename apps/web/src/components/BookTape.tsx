"use client";

import { useEffect, useRef, useState } from "react";
import { HEAT_ROWS, type Sample } from "@/lib/orderbook";

export const BID = "bid", ASK = "ask";   // colour tokens: blue is bids and orange is asks everywhere on the desk
const PRICE_H = 340, STRIP_H = 64, GAP = 26, AXIS_W = 78, AXIS_H = 20;
const HEIGHT = PRICE_H + 2 * (GAP + STRIP_H) + AXIS_H;
const MARGIN = 25;                     // rows kept visible beyond the highest and lowest price
const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString("en-GB");

type Layout = { from: number; span: number; col: number; top: number; rows: number; rowH: number; plotW: number };

function layout(samples: Sample[], span: number, width: number, step: number): Layout {
  const last = samples[samples.length - 1], from = last.sec - span + 1, plotW = width - AXIS_W;
  let lo = Infinity, hi = -Infinity;
  for (const s of samples) if (s.sec >= from) { lo = Math.min(lo, s.mid); hi = Math.max(hi, s.mid); }
  // Follow the latest price when the move is larger than the picture.
  const now = Math.floor(last.mid / step);
  const top = Math.min(Math.floor(hi / step) + MARGIN, now + 2 * HEAT_ROWS), bottom = Math.max(Math.floor(lo / step) - MARGIN, now - 2 * HEAT_ROWS);
  const rows = top - bottom + 1;
  return { from, span, col: plotW / span, top, rows, rowH: PRICE_H / rows, plotW };
}

/** Resting size by price over time, with the lean of the book and the trades under it on the same clock. */
export function BookTape({ samples, step, decimals, span, label }: { samples: Sample[]; step: number; decimals: number; span: number; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const last = samples[samples.length - 1];
  const price = (p: number) => p.toFixed(decimals);

  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const v = last && width > AXIS_W ? layout(samples, span, width, step) : null;
  const shown = v ? samples.filter((s) => s.sec >= v.from) : [];

  useEffect(() => {
    const c = canvas.current, g = c?.getContext("2d");
    if (!c || !g || !v) return;
    const css = getComputedStyle(document.documentElement), color = (n: string) => css.getPropertyValue(`--color-${n}`).trim();
    const bid = color(BID), ask = color(ASK);
    const dpr = window.devicePixelRatio || 1;
    c.width = width * dpr;
    c.height = HEIGHT * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = color("desk");
    g.fillRect(0, 0, v.plotW, PRICE_H);
    const x = (sec: number) => (sec - v.from) * v.col, y = (row: number) => (v.top - row) * v.rowH;

    // Brightness is relative to the largest sizes on screen; the very largest 2% share the top shade.
    const sizes = shown.flatMap((s) => [...s.heat].filter((q) => q > 0)).sort((a, b) => a - b);
    const full = sizes[Math.floor(sizes.length * 0.98)] || 1;
    const skip = Math.ceil(1 / v.col);                // seconds per pixel when the picture is long
    for (const s of shown) {
      if (s.sec % skip) continue;
      for (let i = 0; i < s.heat.length; i++) {
        const row = s.row0 + i;
        if (!(s.heat[i] > 0) || row > v.top || row <= v.top - v.rows) continue;
        g.fillStyle = (row + 0.5) * step < s.mid ? bid : ask;
        g.globalAlpha = 0.08 + 0.92 * Math.min(1, s.heat[i] / full);
        g.fillRect(x(s.sec), y(row), Math.ceil(v.col * skip + 0.2), Math.ceil(v.rowH + 0.2));
      }
    }

    g.globalAlpha = 1;
    g.strokeStyle = color("text");
    g.lineWidth = 2;
    g.lineJoin = "round";
    g.beginPath();
    shown.forEach((s, i) => {
      const px = x(s.sec) + v.col / 2, py = (v.top + 1 - s.mid / step) * v.rowH;
      if (i && s.sec - shown[i - 1].sec <= 5) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    g.stroke();

    const strip = (n: number, title: string, value: (s: Sample) => number, scale: number) => {
      const top = PRICE_H + GAP + n * (STRIP_H + GAP), mid = top + STRIP_H / 2;
      g.fillStyle = color("desk");
      g.fillRect(0, top, v.plotW, STRIP_H);
      for (const s of shown) {
        const h = (Math.max(-1, Math.min(1, value(s) / scale)) * STRIP_H) / 2;
        g.fillStyle = h > 0 ? bid : ask;
        g.fillRect(x(s.sec), h > 0 ? mid - h : mid, Math.max(1, v.col - (v.col > 4 ? 1 : 0)), Math.abs(h));
      }
      g.fillStyle = color("line-strong");
      g.fillRect(0, mid, v.plotW, 1);
      g.fillStyle = color("dim");
      g.textAlign = "left";
      g.fillText(title, 0, top - 8);
    };
    g.font = `13px ${getComputedStyle(document.body).fontFamily}`;
    const net = shown.map((s) => Math.abs(s.buy - s.sell)).filter((q) => q > 0).sort((a, b) => a - b);
    strip(0, "Book lean, top 10 levels (up: more bids)", (s) => s.top10, 1);
    strip(1, "Net market buying each second (down: selling)", (s) => s.buy - s.sell, net[Math.floor(net.length * 0.98)] || 1);

    g.fillStyle = color("mute");
    const every = Math.ceil(28 / v.rowH);
    for (let r = v.top - (v.top % every); r > v.top - v.rows; r -= every) if (y(r) > 8 && y(r) < PRICE_H - 4) g.fillText(price(r * step), v.plotW + 8, y(r) + v.rowH + 3);
    const ticks = Math.max(2, Math.floor(v.plotW / 140));
    for (let i = 0; i < ticks; i++) {
      const sec = v.from + Math.round((i * v.span) / ticks);
      g.fillText(clock(sec), x(sec), HEIGHT - 5);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest follows from these; pointing redraws nothing
  }, [samples, span, width, step, decimals]);

  const hit = (() => {
    if (!v || !spot || spot.x < 0 || spot.x >= v.plotW) return null;
    const sec = v.from + Math.floor(spot.x / v.col), s = shown.find((q) => q.sec === sec);
    if (!s) return `${clock(sec)} · no sample`;
    const row = v.top - Math.floor(spot.y / v.rowH), q = s.heat[row - s.row0];
    const at = spot.y >= PRICE_H ? "" : ` · ${price(row * step)} to ${price((row + 1) * step)}: ${q === undefined || Number.isNaN(q) ? "not known" : `${size(q)} ${(row + 0.5) * step < s.mid ? "bid" : "offered"}`}`;
    return `${clock(sec)} · middle ${price(s.mid)}${at} · lean ${(s.top10 * 100).toFixed(0)}% · bought ${size(s.buy)}, sold ${size(s.sell)}`;
  })();

  return (
    <div className="space-y-2">
      <p className="num min-h-10 text-[14.5px] text-dim sm:min-h-5">{hit ?? "Point at the picture to read a price and time."}</p>
      <div ref={box} className="relative" style={{ height: HEIGHT }} onPointerLeave={() => setSpot(null)} onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setSpot({ x: e.clientX - r.left, y: e.clientY - r.top });
      }}>
        <canvas ref={canvas} role="img" aria-label={label} style={{ width: "100%", height: HEIGHT }} className="absolute inset-0" />
        {v && spot && spot.x < v.plotW && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-mute" style={{ left: spot.x }} />}
        {v && spot && spot.x < v.plotW && spot.y < PRICE_H && <span aria-hidden className="pointer-events-none absolute left-0 h-px bg-mute" style={{ top: spot.y, width: v.plotW }} />}
      </div>
    </div>
  );
}

export function size(q: number): string {
  if (q >= 1e6) return `${(q / 1e6).toFixed(2)}M`;
  if (q >= 1e4) return `${(q / 1e3).toFixed(1)}k`;
  return q.toLocaleString("en-US", { maximumFractionDigits: q >= 100 ? 0 : q >= 1 ? 2 : 4 });
}
