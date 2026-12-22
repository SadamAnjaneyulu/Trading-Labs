"use client";

import { useEffect, useRef, useState } from "react";
import type { Grid } from "@/lib/charts";
import { num, pct01 } from "@/lib/format";
import { Note } from "./ui";

export function Snapshot({ data, name }: { data: unknown; name: string }) {
  return <button className="btn btn-sm" onClick={() => {
    const a = document.createElement("a");
    a.download = name + ".json";
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ schema: "Trading Labs charts v1", data }, null, 2)], { type: "application/json" }));
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }}>Download numbers &amp; settings</button>;
}

/** About `count` round values that span the range. */
export function ticks(min: number, max: number, count = 4): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / count, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999)!;
  const out: number[] = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k++) out.push(k * step);
  return out;
}

/** Decimals needed to write a tick step in full, so 2.5 steps do not read 12.5 as 13. */
const decimals = (step: number) => {
  for (let n = 0; n < 6; n++) if (Math.abs(step * 10 ** n - Math.round(step * 10 ** n)) < 1e-6 * step * 10 ** n) return n;
  return 6;
};

const TONE = { accent: "var(--color-accent)", second: "var(--color-second)" };

/** One series over time. `area` fills to zero, `shadeFrom` tints everything from that point on. */
export function LinePlot({ title, labels, values, percent, hint, tone = "accent", area, shadeFrom, shadeLabel }: {
  title: string; labels: string[]; values: (number | null)[]; percent?: boolean; hint?: string;
  tone?: keyof typeof TONE; area?: boolean; shadeFrom?: number; shadeLabel?: string;
}) {
  const [focus, setFocus] = useState<number | null>(null);
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!valid.length) return <p className="hint">{title} needs more observations or nonzero variation.</p>;
  const max = Math.max(...valid, ...(area ? [0] : [])), min = Math.min(...valid, ...(area ? [0] : []));
  const x = (i: number) => 1000*i / Math.max(1, values.length-1);
  const y = (v: number) => max === min ? 50 : 96 - 92*(v-min)/(max-min);
  const path = values.map((v, i) => v == null ? "" : `${values[i-1] == null ? "M" : "L"}${x(i)},${y(v)}`).join(" ");
  const fmt = (v: number | null) => percent ? pct01(v, 2) : num(v);
  const marks = ticks(min, max);
  const gap = marks.length > 1 ? marks[1] - marks[0] : 1;
  const places = decimals(percent ? gap * 100 : gap);
  const mark = (v: number) => percent ? `${(v * 100).toFixed(places)}%` : v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
  const k = Math.min(values.length-1, focus ?? values.length-1);
  const dates = [0, .25, .5, .75, 1].map((t) => Math.round(t * (labels.length - 1))).filter((n, i, all) => all.indexOf(n) === i);
  return <figure className="min-w-0 space-y-3 rounded-[4px] has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-4 has-[input:focus-visible]:outline-accent">
    <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="text-[17px] font-semibold">{title}</span><span className="num text-[14.5px] text-dim">{labels[k]} · {fmt(values[k])}</span>
    </figcaption>
    <div className="flex gap-3">
      <svg className="h-52 min-w-0 grow cursor-crosshair overflow-visible" viewBox="0 0 1000 100" preserveAspectRatio="none"
        role="img" aria-label={title} onPointerLeave={() => setFocus(null)} onPointerMove={e => {
          const r = e.currentTarget.getBoundingClientRect();
          setFocus(Math.max(0, Math.min(values.length-1, Math.round((e.clientX - r.left) / r.width * (values.length-1)))));
        }}>
        {shadeFrom != null && shadeFrom < values.length && <rect x={x(shadeFrom)} width={1000 - x(shadeFrom)} height="100" className="fill-raise" />}
        {marks.map(v => <line key={v} y1={y(v)} y2={y(v)} x2="1000" className={v === 0 && min < 0 ? "stroke-line-strong" : "stroke-line"} vectorEffect="non-scaling-stroke" />)}
        {area && valid.length === values.length && <path d={`${path} L1000,${y(0)} L0,${y(0)}Z`} fill={TONE[tone]} fillOpacity=".14" />}
        <path d={path} stroke={TONE[tone]} strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
        {focus != null && <line x1={x(k)} x2={x(k)} y2="100" className="stroke-mute" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
        {values[k] != null && <line x1={x(k)} x2={x(k)} y1={y(values[k])} y2={y(values[k])} stroke={TONE[tone]} strokeWidth="8" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="num relative w-[4.5rem] flex-none text-[13px] text-mute">{marks.map(v => <span key={v} className="absolute left-0 -translate-y-1/2" style={{ top: `${y(v)}%` }}>{mark(v)}</span>)}</div>
    </div>
    <div className="num flex justify-between pr-[5.25rem] text-[13px] text-mute">{dates.map((n, i) => <span key={n} className={i % 2 ? "hidden sm:inline" : ""}>{labels[n]}</span>)}</div>
    {shadeFrom != null && shadeLabel && shadeFrom < values.length && <p className="flex items-center gap-2 text-[14px] text-dim"><span aria-hidden className="size-3.5 rounded-[2px] border border-line bg-raise" />{shadeLabel}</p>}
    <input type="range" className="sr-only" aria-label={"Inspect " + title} min={0} max={values.length-1} value={k} onChange={e => setFocus(Number(e.target.value))} />
    {hint && <Note>{hint}</Note>}
  </figure>;
}

const STOPS = 6, START = { turn: 35, tilt: 32 };
/** Seven colours joined in order. Each end and the stops between them follow the theme. */
const heat = (t: number) => {
  const k = Math.min(STOPS - 1, Math.floor(t * STOPS));
  return `color-mix(in oklab, var(--color-scale-${k + 1}) ${(100 * (t * STOPS - k)).toFixed(0)}%, var(--color-scale-${k}))`;
};

/** The drawn width in pixels, so labels keep their size on a phone. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([e]) => { if (e.contentRect.width > 0) setWidth(Math.round(e.contentRect.width)); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

type Solid = {
  grid: Grid; title: string; xName: string; yName: string; unit: string; even: boolean;
  scale: (v: number) => number; levels: number[]; label: (i: number, j: number) => string;
  spot: [number, number] | null; onSpot: (at: [number, number] | null) => void;
};

/** The same grid as a solid in a box: it turns, tilts, and names the nearest point. Holes stay open. */
function Surface({ grid: { x, y, z }, title, xName, yName, unit, even, scale, levels, label, spot, onSpot }: Solid) {
  const [turn, setTurn] = useState(START.turn), [tilt, setTilt] = useState(START.tilt);
  const [box, W] = useWidth();
  const held = useRef<{ x: number; y: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const H = Math.round(Math.max(300, Math.min(560, W * .56)));
  const a = turn * Math.PI / 180, e = tilt * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);

  // Half the floor's length and depth, and the height, in units that are then fitted to the drawing.
  const narrow = W < 560, LX = .64, LY = .46, TALL = narrow ? .8 : .56;
  const px = (j: number) => LX * (2 * (x[j] - x[0]) / (x[x.length - 1] - x[0] || 1) - 1);
  const py = (i: number) => LY * (2 * (even ? i / (y.length - 1 || 1) : (y[i] - y[0]) / (y[y.length - 1] - y[0] || 1)) - 1);
  const pz = (t: number) => TALL * (.12 + .88 * t);
  const reach = Math.hypot(LX, LY), padX = narrow ? 26 : 64;
  const size = Math.min((W - 2 * padX) / (2 * reach), (H - 76) / (2 * reach * Math.sin(e) + TALL * Math.cos(e)));
  const at = (u: number, v: number, h: number) => ({
    x: W / 2 + (narrow ? 12 : 0) + size * (u * cos - v * sin),
    y: (H + size * TALL * Math.cos(e)) / 2 - 6 + size * ((u * sin + v * cos) * Math.sin(e) - h * Math.cos(e)),
  });
  type P = { x: number; y: number };
  const pts = (list: P[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const line = (p: P, q: P) => ({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });

  // The floor edges nearest the reader carry the names, and the walls stand on the far ones.
  const nearV = cos >= 0 ? LY : -LY, nearU = sin >= 0 ? LX : -LX;
  const some = (n: number) => [...new Set([0, .25, .5, .75, 1].map((t) => Math.round(t * (n - 1))))];
  const beyond = (p: P, from: P, by: number) => {
    const len = Math.hypot(p.x - from.x, p.y - from.y) || 1;
    return { x: p.x + (p.x - from.x) / len * by, y: p.y + (p.y - from.y) / len * by + 5 };
  };
  const corner = [at(nearU, -nearV, 0), at(-nearU, nearV, 0)];
  const post = corner[0].x < corner[1].x ? [nearU, -nearV] : [-nearU, nearV];
  const names: { text: string; x: number; y: number; end?: boolean; bold?: boolean }[] = [];
  // A name that would cover one already placed is left out.
  const place = (n: (typeof names)[number]) => {
    const wide = (t: string) => t.length * 6.6 + 8;
    if (!names.some((o) => Math.abs(o.y - n.y) < 16 && Math.abs(o.x - n.x) < (wide(o.text) + wide(n.text)) / 2)) names.push(n);
  };
  place({ text: xName, bold: true, ...beyond(at(0, nearV, 0), at(0, -nearV, 0), 46) });
  place({ text: yName, bold: true, ...beyond(at(nearU, 0, 0), at(-nearU, 0, 0), 52) });
  const places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  for (const t of levels) { const p = at(post[0], post[1], pz(scale(t))); place({ text: `${t.toFixed(places)}${unit}`, x: p.x - 10, y: p.y + 4, end: true }); }
  for (const j of some(x.length)) place({ text: String(x[j]), ...beyond(at(px(j), nearV, 0), at(px(j), -nearV, 0), 20) });
  for (const i of some(y.length)) place({ text: String(y[i]), ...beyond(at(nearU, py(i), 0), at(-nearU, py(i), 0), 24) });

  // Each square between four quoted points is cut into small tiles, so colour and slope change smoothly.
  const squares = z.slice(0, -1).flatMap((row, i) => row.slice(0, -1).flatMap((v, j) => {
    const q = [v, row[j + 1], z[i + 1][j], z[i + 1][j + 1]];
    return q.every((c) => c != null) ? [{ i, j, q: q as number[] }] : [];
  }));
  // Coarser while it is being dragged, so it keeps up with the hand.
  const cut = Math.max(1, Math.min(6, Math.floor(Math.sqrt((moving ? 400 : 1300) / (squares.length || 1)))));
  const blend = (q: number[], s: number, t: number) => q[0] * (1 - s) * (1 - t) + q[1] * s * (1 - t) + q[2] * (1 - s) * t + q[3] * s * t;
  const far = (u: number, v: number) => u * sin + v * cos;
  const parts = squares.flatMap(({ i, j, q }) => {
    const u = (s: number) => px(j) + s * (px(j + 1) - px(j)), v = (t: number) => py(i) + t * (py(i + 1) - py(i));
    const h = q.map(scale), top = (s: number, t: number) => at(u(s), v(t), pz(blend(h, s, t)));
    // Each tile also draws its own share of the mesh, so the mesh runs only along real strikes and expiries.
    return Array.from({ length: cut * cut }, (_, k) => {
      const c = k % cut, r = Math.floor(k / cut), d = 1 / cut, s = c * d, t = r * d;
      const A = top(s, t), B = top(s + d, t), C = top(s + d, t + d), D = top(s, t + d);
      const fill = heat(blend(h, s + d / 2, t + d / 2));
      const mesh = [r === 0 && [A, B], c === cut - 1 && [B, C], r === cut - 1 && [C, D], c === 0 && [D, A]].filter((m): m is P[] => !!m);
      return { key: `${i}-${j}-${k}`, d: far(u(s + d / 2), v(t + d / 2)), node: <>
        <polygon points={pts([A, B, C, D])} fill={fill} stroke={fill} strokeWidth=".7" strokeLinejoin="round" />
        {mesh.map(([p, q], m) => <line key={m} {...line(p, q)} className="stroke-black" strokeOpacity=".3" strokeWidth=".8" />)}
      </> };
    });
  });
  const dots = z.flatMap((row, i) => row.flatMap((v, j) => v == null ? [] : [{ i, j, v, ...at(px(j), py(i), pz(scale(v))) }]));
  const drawn = [...parts, ...dots.map((p) => ({ key: `p${p.i}-${p.j}`, d: far(px(p.j), py(p.i)) + .05,
    node: <circle cx={p.x} cy={p.y} r="2.4" fill={heat(scale(p.v))} className="stroke-black" strokeOpacity=".6" strokeWidth=".8" /> }))].sort((p, q) => p.d - q.d);
  const picked = spot && dots.find((p) => p.i === spot[0] && p.j === spot[1]);

  const nearest = (ev: React.PointerEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect(), mx = (ev.clientX - r.left) * W / (r.width || W), my = (ev.clientY - r.top) * H / (r.height || H);
    let best: [number, number] | null = null, gap = 34;
    for (const p of dots) { const d = Math.hypot(p.x - mx, p.y - my); if (d < gap) { gap = d; best = [p.i, p.j]; } }
    if (best) onSpot(best);
  };
  const drop = () => { held.current = null; setMoving(false); };
  const slider = "grow accent-accent";
  return <div className="space-y-3">
    <div ref={box}>
      {/* A finger can turn it sideways and still scroll the page up and down. */}
      <svg className="block w-full touch-pan-y cursor-grab select-none active:cursor-grabbing" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title + " surface"}
        onPointerDown={(ev) => { held.current = { x: ev.clientX, y: ev.clientY }; ev.currentTarget.setPointerCapture?.(ev.pointerId); nearest(ev); }}
        onPointerUp={drop} onPointerCancel={drop}
        onPointerMove={(ev) => {
          const from = held.current;
          if (!from) return nearest(ev);
          held.current = { x: ev.clientX, y: ev.clientY };
          setMoving(true);
          setTurn((t) => (t - (ev.clientX - from.x) / 2.5 + 360) % 360);
          if (ev.pointerType !== "touch") setTilt((t) => Math.max(10, Math.min(80, t + (ev.clientY - from.y) / 3)));
        }}>
        <polygon points={pts([at(-LX, -LY, 0), at(LX, -LY, 0), at(LX, LY, 0), at(-LX, LY, 0)])} className="fill-desk" />
        {[[[-LX, -nearV], [LX, -nearV]], [[-nearU, -LY], [-nearU, LY]]].map(([p, q], k) =>
          <polygon key={k} points={pts([at(p[0], p[1], 0), at(q[0], q[1], 0), at(q[0], q[1], TALL), at(p[0], p[1], TALL)])} className="fill-desk stroke-line" />)}
        <g className="stroke-line">
          {y.map((_, i) => <line key={"y" + i} {...line(at(-LX, py(i), 0), at(LX, py(i), 0))} />)}
          {x.map((_, j) => <line key={"x" + j} {...line(at(px(j), -LY, 0), at(px(j), LY, 0))} />)}
          {levels.map((t) => <polyline key={"z" + t} fill="none" points={pts([at(nearU, -nearV, pz(scale(t))), at(-nearU, -nearV, pz(scale(t))), at(-nearU, nearV, pz(scale(t)))])} />)}
        </g>
        {drawn.map((p) => <g key={p.key}>{p.node}</g>)}
        {names.map((n) => <text key={n.text + n.x} x={n.x} y={n.y} textAnchor={n.end ? "end" : "middle"} className={`num text-[13px] ${n.bold ? "fill-text font-semibold" : "fill-dim"}`}>{n.text}</text>)}
        {picked && <g pointerEvents="none">
          <line {...line(picked, at(px(picked.j), py(picked.i), 0))} className="stroke-text" strokeDasharray="3 3" />
          <circle cx={picked.x} cy={picked.y} r="6" fill={heat(scale(picked.v))} className="stroke-text" strokeWidth="2" />
        </g>}
      </svg>
    </div>
    <p className="num text-center text-[15px] font-medium">{picked ? label(picked.i, picked.j) : <span className="font-normal text-dim">Point at the surface to read a value. Drag to turn it.</span>}</p>
    <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-x-6 gap-y-2 text-[14.5px] text-dim">
      <label className="flex min-w-56 flex-1 items-center gap-3">Turn<input type="range" className={slider} min={0} max={360} value={Math.round(turn)} onChange={(ev) => setTurn(Number(ev.target.value))} /><span className="num w-10 text-right">{Math.round(turn)}°</span></label>
      <label className="flex min-w-56 flex-1 items-center gap-3">Tilt<input type="range" className={slider} min={10} max={80} value={Math.round(tilt)} onChange={(ev) => setTilt(Number(ev.target.value))} /><span className="num w-10 text-right">{Math.round(tilt)}°</span></label>
      <button type="button" className="btn btn-sm" onClick={() => { setTurn(START.turn); setTilt(START.tilt); }}>Reset view</button>
    </div>
  </div>;
}

export function Matrix({ grid, title, xName, yName, unit = "", domain, start3d = false }: {
  grid: Grid; title: string; xName: string; yName: string; unit?: string; domain?: [number, number]; start3d?: boolean;
}) {
  const [view, setView] = useState(start3d);
  const [spot, setSpot] = useState<[number, number] | null>(null);
  const { x, y, z } = grid;
  const axes = JSON.stringify([x, y]);
  useEffect(() => { setSpot(null); }, [axes]);
  const values = z.flat().filter((v): v is number => v != null && Number.isFinite(v));
  if (!values.length) return <p className="hint">No finite values for {title}.</p>;
  const actualMin = Math.min(...values), actualMax = Math.max(...values);
  const min = domain?.[0] ?? actualMin, max = domain?.[1] ?? actualMax;
  const scale = (v: number) => max === min ? .5 : Math.max(0, Math.min(1, (v-min)/(max-min)));
  // White on the violet end, black from the middle up: each passes AA on its side of the switch.
  const textColor = (v: number) => scale(v) >= .42 ? "var(--color-on-scale-high)" : "var(--color-on-scale-low)";
  const label = (i: number, j: number) => `${xName} ${x[j]} · ${yName} ${y[i]} · ${num(z[i][j])}${z[i][j] == null ? "" : unit}`;
  const clippedLow = domain != null && actualMin < min, clippedHigh = domain != null && actualMax > max;
  const legend = (v: number, low: boolean) => `${low && clippedLow ? "≤" : !low && clippedHigh ? "≥" : ""}${num(v)}${unit}`;
  const isIv = /implied volatility|\biv\b/i.test(title);
  const solid = view && x.length > 1 && y.length > 1;
  return <section className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h3 className="text-[19px] font-semibold">{title}</h3>
      <div className="ml-auto flex rounded-[6px] border border-line-strong p-0.5" role="group" aria-label={`How to show ${title}`}>{["Numbers","3D view"].map((name,i) =>
        <button type="button" className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${view === !!i ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`} aria-pressed={view === !!i} key={name} onClick={() => setView(!!i)}>{name}</button>)}</div>
    </div>
    <div className="num flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[14px] text-dim">
      <span>{view ? "Height and colour are the same number" : `${yName} down, ${xName.toLowerCase()} across`}</span>
      <span className="flex items-center gap-2.5" aria-label={`Color scale ${legend(min,true)} to ${legend(max,false)}`}>
        {legend(min,true)}<span className="h-2.5 w-36 rounded-[2px]" style={{background:min === max ? heat(.5) : `linear-gradient(to right in oklab,${[0,1,2,3,4,5,6].map((k) => `var(--color-scale-${k})`).join(",")})`}} />{legend(max,false)}
      </span>
    </div>
    {solid ? <Surface grid={grid} title={title} xName={xName} yName={yName} unit={unit} even={isIv} scale={scale} levels={ticks(min, max)} label={label} spot={spot} onSpot={setSpot} />
      : view ? <p className="hint">A surface needs at least two values on each side. The numbers are in the other view.</p>
      : <p className="num text-[14.5px] text-dim">{spot && z[spot[0]]?.[spot[1]] !== undefined ? label(...spot) : "Inspect any cell for its coordinates."}</p>}
    {!view && <div className="table-scroll max-h-[30rem] overflow-auto rounded-[6px] border border-line">
      <table className="table"><thead><tr><th>{yName} / {xName}</th>{x.map(v => <th key={v} className="!text-right">{v}</th>)}</tr></thead>
        <tbody>{z.map((row,i) => <tr key={y[i]}><td className="sticky left-0 bg-panel font-medium">{y[i]}</td>{row.map((v,j) =>
          <td key={x[j]} className="num" title={label(i,j)} onPointerMove={() => setSpot([i,j])} onClick={() => setSpot([i,j])}
            style={v == null ? {} : { background: heat(scale(v)), color: textColor(v) }}>{v == null ? "—" : `${num(v)}${unit}`}</td>)}</tr>)}</tbody>
      </table>
    </div>}
    {isIv && <Note>Each {view ? "dot is one strike and expiry" : "row is an expiry and each column a strike"}. The number is how much movement options are pricing in, as a yearly percentage. Higher implied volatility means dearer options: violet is cheapest, yellow is dearest. {view
      ? "A slope up to one side means those strikes cost more. Between dots the sheet is a plain blend, not a quote, and a hole means a quote is missing. Expiries are spaced evenly so near ones stay readable."
      : "A dash means no quote."}</Note>}
  </section>;
}

type Row = { params: Record<string, string | number | boolean>; score: number | null };
export function ParameterPlot({ rows }: { rows: Row[] }) {
  const keys = Object.keys(rows[0]?.params ?? {}).filter(k => new Set(rows.map(r => r.params[k])).size > 1);
  if (keys.length !== 2 || !keys.every(k => rows.every(r => typeof r.params[k] === "number"))) return null;
  const axis = (k: string) => [...new Set(rows.map(r => Number(r.params[k])))].sort((a,b) => a-b);
  const x = axis(keys[0]), y = axis(keys[1]);
  if (Math.max(x.length, y.length) > 60) return null;
  const map = new Map(rows.map(r => [r.params[keys[0]] + "/" + r.params[keys[1]], r.score]));
  if (map.size !== rows.length) return null;
  const z = y.map(b => x.map(a => map.get(a + "/" + b) ?? null));
  return <div className="my-4">
    <Matrix title="Sharpe by parameter" grid={{ x, y, z }} xName={keys[0]} yName={keys[1]} />
    <div className="mt-3"><Note>A broad area of similar results is less sensitive to tuning than one isolated peak. Check the choice on days the search never saw. In the 3D view only the dots were tested: the sheet between them is a plain blend.</Note></div>
  </div>;
}
