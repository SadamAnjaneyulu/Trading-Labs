"use client";

import { useEffect, useMemo, useState } from "react";
import type { Grid } from "@/lib/charts";
import { num, pct01 } from "@/lib/format";
import { HEAT, HEAT_KEY, heatCss, heatText, readHeat, type Heat } from "@/lib/heat";
import { solidFromGrid, type Solid } from "@/lib/solid";
import { decimals, ticks } from "@/lib/ticks";
import { Surface3D } from "./Surface3D";
import { Note } from "./ui";

export function Snapshot({ data, name }: { data: unknown; name: string }) {
  return <button className="btn btn-sm" onClick={() => {
    const a = document.createElement("a");
    a.download = name + ".json";
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ schema: "Trading Labs charts v1", data }, null, 2)], { type: "application/json" }));
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }}>Download numbers &amp; settings</button>;
}

const TONE = { accent: "var(--color-accent)", second: "var(--color-second)" };

/** One series over time. `area` fills to zero, `shadeFrom` tints everything from that point on. */
export function LinePlot({ title, labels, values, percent, hint, tone = "accent", area, shadeFrom, shadeLabel, band, other }: {
  title: string; labels: string[]; values: (number | null)[]; percent?: boolean; hint?: string;
  tone?: keyof typeof TONE; area?: boolean; shadeFrom?: number; shadeLabel?: string;
  /** A range around each value, shaded behind the line. Same length as values, no gaps. */
  band?: { low: number[]; high: number[] };
  /** A second series on the same scale. With it, `name` says which line `values` is. */
  other?: { name: string; other: string; values: number[] };
}) {
  const [focus, setFocus] = useState<number | null>(null);
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!valid.length) return <p className="hint">{title} needs more observations or nonzero variation.</p>;
  const reach = [...valid, ...(area || band ? [0] : []), ...(band?.low ?? []), ...(band?.high ?? []), ...(other?.values ?? [])];
  const max = Math.max(...reach), min = Math.min(...reach);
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
      <span className="text-title font-semibold">{title}</span><span className="num text-label text-dim">{labels[k]} · {other ? `${other.name} ${fmt(values[k])} · ${other.other} ${fmt(other.values[k])}` : fmt(values[k])}</span>
    </figcaption>
    <div className="flex gap-3">
      <svg className="h-52 min-w-0 grow cursor-crosshair overflow-visible" viewBox="0 0 1000 100" preserveAspectRatio="none"
        role="img" aria-label={title} onPointerLeave={() => setFocus(null)} onPointerMove={e => {
          const r = e.currentTarget.getBoundingClientRect();
          setFocus(Math.max(0, Math.min(values.length-1, Math.round((e.clientX - r.left) / r.width * (values.length-1)))));
        }}>
        {shadeFrom != null && shadeFrom < values.length && <rect x={x(shadeFrom)} width={1000 - x(shadeFrom)} height="100" className="fill-raise" />}
        {marks.map(v => <line key={v} y1={y(v)} y2={y(v)} x2="1000" className={v === 0 && min < 0 ? "stroke-line-strong" : "stroke-line [stroke-dasharray:2_3]"} vectorEffect="non-scaling-stroke" />)}
        {band && <path d={`${band.high.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ")} ${band.low.map((v, i) => `L${x(i)},${y(v)}`).reverse().join(" ")}Z`} fill={TONE[tone]} fillOpacity=".16" />}
        {area && valid.length === values.length && <path d={`${path} L1000,${y(0)} L0,${y(0)}Z`} fill={TONE[tone]} fillOpacity=".14" />}
        <path d={path} stroke={TONE[tone]} strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
        {other && <path d={other.values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ")} stroke={TONE.second} strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />}
        {focus != null && <line x1={x(k)} x2={x(k)} y2="100" className="stroke-mute" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
        {values[k] != null && <line x1={x(k)} x2={x(k)} y1={y(values[k])} y2={y(values[k])} stroke={TONE[tone]} strokeWidth="8" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="num relative w-[4.5rem] flex-none text-caption text-mute">{marks.map(v => <span key={v} className="absolute left-0 -translate-y-1/2" style={{ top: `${y(v)}%` }}>{mark(v)}</span>)}</div>
    </div>
    <div className="num flex justify-between pr-[5.25rem] text-caption text-mute">{dates.map((n, i) => <span key={n} className={i % 2 ? "hidden sm:inline" : ""}>{labels[n]}</span>)}</div>
    {other && <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-dim">
      {[[other.name, TONE[tone]], [other.other, TONE.second]].map(([label, colour]) => <span key={label} className="flex items-center gap-2"><span aria-hidden className="h-0.5 w-4" style={{ background: colour }} />{label}</span>)}
    </p>}
    {shadeFrom != null && shadeLabel && shadeFrom < values.length && <p className="flex items-center gap-2 text-label text-dim"><span aria-hidden className="size-3.5 rounded-[2px] border border-line bg-raise" />{shadeLabel}</p>}
    <input type="range" className="sr-only" aria-label={"Inspect " + title} min={0} max={values.length-1} value={k} onChange={e => setFocus(Number(e.target.value))} />
    {hint && <Note>{hint}</Note>}
  </figure>;
}

export function Matrix({ grid, solid, title, xName, yName, unit = "", domain, start3d = false }: {
  grid: Grid; title: string; xName: string; yName: string; unit?: string; domain?: [number, number]; start3d?: boolean;
  /** A finer sheet for the 3D view, when there is more to show than the grid holds. */
  solid?: Solid | null;
}) {
  const [view, setView] = useState(start3d);
  const [heat, setHeat] = useState<Heat>("rainbow");
  useEffect(() => { setHeat(readHeat()); }, []);
  const [spot, setSpot] = useState<[number, number] | null>(null);
  const { x, y, z } = grid;
  const axes = JSON.stringify([x, y]);
  useEffect(() => { setSpot(null); }, [axes]);
  const isIv = /implied volatility|\biv\b/i.test(title), key = JSON.stringify(grid);
  const sheet = useMemo(() => solid ?? solidFromGrid(grid, { x: xName, y: yName, z: isIv ? "Implied volatility" : title.split(" ")[0], unit }, isIv),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key holds the numbers of the grid
    [solid, key, xName, yName, title, unit, isIv]);
  const values = (view && sheet ? sheet.dots.map((d) => d.v) : z.flat()).filter((v): v is number => v != null && Number.isFinite(v));
  if (!values.length) return <p className="hint">No finite values for {title}.</p>;
  const actualMin = Math.min(...values), actualMax = Math.max(...values);
  const min = domain?.[0] ?? actualMin, max = domain?.[1] ?? actualMax;
  const scale = (v: number) => max === min ? .5 : Math.max(0, Math.min(1, (v-min)/(max-min)));
  const label = (i: number, j: number) => `${xName} ${x[j]} · ${yName} ${y[i]} · ${num(z[i][j])}${z[i][j] == null ? "" : unit}`;
  const clippedLow = domain != null && actualMin < min, clippedHigh = domain != null && actualMax > max;
  const legend = (v: number, low: boolean) => `${low && clippedLow ? "≤" : !low && clippedHigh ? "≥" : ""}${num(v)}${unit}`;
  const button = (on: boolean) => `h-8 cursor-pointer rounded-[4px] px-3 text-label ${on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`;
  return <section className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h3 className="text-heading font-semibold">{title}</h3>
      <div className="ml-auto flex rounded-[var(--r-ctl)] border border-line-strong p-0.5" role="group" aria-label={`How to show ${title}`}>{["Numbers","3D view"].map((name,i) =>
        <button type="button" className={button(view === !!i)} aria-pressed={view === !!i} key={name} onClick={() => setView(!!i)}>{name}</button>)}</div>
    </div>
    <div className="num flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-label text-dim">
      <span className="flex items-center gap-2.5" aria-label={`Color scale ${legend(min,true)} to ${legend(max,false)}`}>
        {legend(min,true)}<span className="h-3 w-40 rounded-[2px]" style={{background:min === max ? heatCss(heat, .5) : `linear-gradient(to right,${HEAT[heat].stops.join(",")})`}} />{legend(max,false)}
      </span>
      <label className="flex items-center gap-2">Colours
        <select className="input !h-8 !w-auto !py-0" value={heat} onChange={(e) => {
          const next = e.target.value as Heat;
          setHeat(next);
          try { localStorage.setItem(HEAT_KEY, next); } catch { /* storage is blocked: the choice lasts until the page closes */ }
        }}>{Object.entries(HEAT).map(([k, h]) => <option key={k} value={k}>{h.name}</option>)}</select>
      </label>
    </div>
    {view ? sheet ? <Surface3D solid={sheet} title={title} heat={heat} scale={scale} range={[min, max]} />
      : <p className="hint">A surface needs at least two values on each side. The numbers are in the other view.</p>
      : <p className="num text-label text-dim">{spot && z[spot[0]]?.[spot[1]] !== undefined ? label(...spot) : "Inspect any cell for its coordinates."}</p>}
    {!view && <div className="table-scroll max-h-[30rem] overflow-auto rounded-[var(--r-ctl)] border border-line">
      <table className="table"><thead><tr><th>{yName} / {xName}</th>{x.map(v => <th key={v} className="!text-right">{v}</th>)}</tr></thead>
        <tbody>{z.map((row,i) => <tr key={y[i]}><td className="sticky left-0 bg-panel font-medium">{y[i]}</td>{row.map((v,j) =>
          <td key={x[j]} className="num" title={label(i,j)} onPointerMove={() => setSpot([i,j])} onClick={() => setSpot([i,j])}
            style={v == null ? {} : { background: heatCss(heat, scale(v)), color: heatText(heat, scale(v)) }}>{v == null ? "—" : `${num(v)}${unit}`}</td>)}</tr>)}</tbody>
      </table>
    </div>}
    {isIv && <Note>{view ? "Each dot is one option quote and each dark line is one expiry." : "Each row is an expiry and each column a strike."} The number is how much movement options are pricing in, as a yearly percentage. Higher implied volatility means dearer options. {view
      ? `${sheet?.forward != null ? "The white line is today’s forward price. " : ""}The sheet passes through every quote. Between quotes it is a smooth estimate, and it stops where the quotes stop. Days are on a square root scale, so near expiries stay readable.`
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
