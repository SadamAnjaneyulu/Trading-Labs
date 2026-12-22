"use client";

import { useEffect, useState } from "react";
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
  const places = Math.min(6, Math.max(0, -Math.floor(Math.log10(percent ? gap * 100 : gap) + 1e-9)));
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

export function Matrix({ grid, title, xName, yName, unit = "", domain }: {
  grid: Grid; title: string; xName: string; yName: string; unit?: string; domain?: [number, number];
}) {
  const [view, setView] = useState(false);
  const [angle, setAngle] = useState(32);
  const [spot, setSpot] = useState("");
  const { x, y, z } = grid;
  const dataKey = JSON.stringify([x, y, z, domain]);
  useEffect(() => { setSpot(""); }, [dataKey]);
  const values = z.flat().filter((v): v is number => v != null && Number.isFinite(v));
  if (!values.length) return <p className="hint">No finite values for {title}.</p>;
  const actualMin = Math.min(...values), actualMax = Math.max(...values);
  const min = domain?.[0] ?? actualMin, max = domain?.[1] ?? actualMax;
  const scale = (v: number) => max === min ? .5 : Math.max(0, Math.min(1, (v-min)/(max-min)));
  // One hue, light to dark, so more colour always means a higher number. Both ends follow the theme.
  const at = (t: number) => `color-mix(in oklab, var(--color-scale-high) ${(100 * t).toFixed(1)}%, var(--color-scale-low))`;
  const color = (v: number) => at(scale(v));
  const textColor = (v: number) => scale(v) >= .68 ? "var(--color-on-accent)" : "var(--color-text)";
  const label = (i: number, j: number) => `${xName} ${x[j]} · ${yName} ${y[i]} · ${num(z[i][j])}${z[i][j] == null ? "" : unit}`;
  const a = angle * Math.PI / 180;
  const project = (i: number, j: number) => {
    const u = (x[j]-x[0])/(x[x.length-1]-x[0] || 1)-.5;
    const v = (y[i]-y[0])/(y[y.length-1]-y[0] || 1)-.5;
    const d = u*Math.sin(a) + v*Math.cos(a);
    return { x: 380+410*(u*Math.cos(a)-v*Math.sin(a)), y: 245+166*d, d };
  };
  const point = (i: number, j: number) => {
    const p = project(i,j);
    return [p.x, p.y-150*scale(z[i][j]!)].join(",");
  };
  const vertices = view ? z.flatMap((row, i) => row.flatMap((v, j) => v == null ? [] : [{ i, j, v, ...project(i, j) }])) : [];
  const faces = view ? z.flatMap((row, i) => row.flatMap((v, j) =>
    i+1 < z.length && j+1 < row.length && v != null && z[i+1][j] != null && z[i+1][j+1] != null && z[i][j+1] != null
      ? [{ i, j, d: (project(i,j).d+project(i+1,j).d+project(i+1,j+1).d+project(i,j+1).d)/4,
        v: (v+z[i+1][j]!+z[i+1][j+1]!+z[i][j+1]!)/4 }] : [])).sort((a,b) => a.d-b.d) : [];
  const clippedLow = domain != null && actualMin < min, clippedHigh = domain != null && actualMax > max;
  const legend = (v: number, low: boolean) => `${low && clippedLow ? "≤" : !low && clippedHigh ? "≥" : ""}${num(v)}${unit}`;
  const isIv = /implied volatility|\biv\b/i.test(title);
  // Name the strikes and days along the two edges nearest the reader, whichever way the surface is turned.
  const some = (n: number) => [...new Set([0, .25, .5, .75, 1].map(t => Math.round(t * (n - 1))))];
  const front = project(0, x.length >> 1).y > project(y.length - 1, x.length >> 1).y ? 0 : y.length - 1;
  const side = project(y.length >> 1, 0).y > project(y.length >> 1, x.length - 1).y ? 0 : x.length - 1;
  // Each edge's labels move away along the other edge, so the two sets part at the shared corner.
  const beyond = (p: { x: number; y: number }, from: { x: number; y: number }, by: number) => {
    const dx = p.x - from.x, dy = p.y - from.y, len = Math.hypot(dx, dy) || 1;
    return { x: p.x + dx / len * by, y: p.y + dy / len * by + 5 };
  };
  const xNames = some(x.length).map((j) => ({ text: x[j], ...beyond(project(front, j), project(y.length - 1 - front, j), 24) }));
  // Near expiries sit almost on top of each other: a name that would cover the last one is left out.
  const yNames = some(y.length).map((i) => ({ text: y[i], ...beyond(project(i, side), project(i, x.length - 1 - side), 26) }))
    .reduceRight<{ text: number | string; x: number; y: number }[]>((kept, n) => (kept.some((k) => Math.hypot(k.x - n.x, k.y - n.y) < 24) ? kept : [...kept, n]), []);
  return <section className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h3 className="text-[19px] font-semibold">{title}</h3>
      <div className="ml-auto flex rounded-[6px] border border-line-strong p-0.5" role="group" aria-label={`How to show ${title}`}>{["Numbers","3D view"].map((name,i) =>
        <button type="button" className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${view === !!i ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`} aria-pressed={view === !!i} key={name} onClick={() => setView(!!i)}>{name}</button>)}</div>
    </div>
    <div className="num flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[14px] text-dim">
      <span>{yName} down, {xName.toLowerCase()} across</span>
      <span className="flex items-center gap-2.5" aria-label={`Color scale ${legend(min,true)} to ${legend(max,false)}`}>
        {legend(min,true)}<span className="h-2.5 w-36 rounded-[2px]" style={{background:min === max ? color(min) : `linear-gradient(to right in oklab,${at(0)},${at(1)})`}} />{legend(max,false)}
      </span>
    </div>
    {view && <>
      <svg className="mx-auto w-full max-w-4xl touch-pan-y cursor-grab active:cursor-grabbing" viewBox="0 -36 760 460" role="img" aria-label={title + " surface"}
        onPointerMove={e => { if (e.buttons === 1) setAngle(a => (a - e.movementX / 2 + 360) % 360); }}>
        {y.map((_, i) => <line key={i} x1={project(i,0).x} y1={project(i,0).y} x2={project(i,x.length-1).x} y2={project(i,x.length-1).y} className="stroke-line" />)}
        {x.map((_, j) => <line key={j} x1={project(0,j).x} y1={project(0,j).y} x2={project(y.length-1,j).x} y2={project(y.length-1,j).y} className="stroke-line" />)}
        {faces.map(({i,j,v}) => <polygon key={`face-${i}-${j}`} points={[point(i,j), point(i+1,j), point(i+1,j+1), point(i,j+1)].join(" ")}
          className="stroke-panel" strokeWidth=".9" strokeLinejoin="round" fill={color(v)} onPointerMove={() => setSpot(label(i,j))} />)}
        {vertices.map(({ i, j, v, x: cx, y: cy }) =>
          <circle key={i+"-"+j} cx={cx} cy={cy-150*scale(v)} r="2.6" fill={color(v)} className="stroke-panel" strokeWidth="1" onPointerMove={() => setSpot(label(i,j))} onClick={() => setSpot(label(i,j))}>
            <title>{label(i,j)}</title></circle>)}
        {xNames.map((n) => <text key={"x"+n.text} x={n.x} y={n.y} textAnchor="middle" className="num fill-dim text-[13px]">{n.text}</text>)}
        {yNames.map((n) => <text key={"y"+n.text} x={n.x} y={n.y} textAnchor="middle" className="num fill-accent text-[13px]">{n.text}</text>)}
      </svg>
      <p className="text-center text-[14px] text-dim">{xName} in grey, {yName.toLowerCase()} in <span className="text-accent">blue</span>. Height and colour are the same number.</p>
      <label className="mx-auto flex max-w-md items-center gap-3 text-[14.5px] text-dim">Turn it
        <input type="range" className="grow accent-accent" min={0} max={360} value={Math.round(angle)} onChange={e => setAngle(Number(e.target.value))} /><span className="num w-10 text-right">{Math.round(angle)}°</span>
      </label>
    </>}
    <p className="num text-[14.5px] text-dim">{spot || "Inspect any cell for its coordinates."}</p>
    {!view && <div className="table-scroll max-h-[30rem] overflow-auto rounded-[6px] border border-line">
      <table className="table"><thead><tr><th>{yName} / {xName}</th>{x.map(v => <th key={v} className="!text-right">{v}</th>)}</tr></thead>
        <tbody>{z.map((row,i) => <tr key={y[i]}><td className="sticky left-0 bg-panel font-medium">{y[i]}</td>{row.map((v,j) =>
          <td key={x[j]} className="num" title={label(i,j)} onPointerMove={() => setSpot(label(i,j))} onClick={() => setSpot(label(i,j))}
            style={v == null ? {} : { background: color(v), color: textColor(v) }}>{v == null ? "—" : `${num(v)}${unit}`}</td>)}</tr>)}</tbody>
      </table>
    </div>}
    {isIv && <Note>Each row is an expiry and each column a strike. Each number is how much movement options are pricing in, as a yearly percentage. Higher implied volatility means dearer options. {view ? "A slope up to one side means those strikes cost more; a gap means no quote." : "Darker means dearer in the light theme, brighter in the dark one. A dash means no quote."}</Note>}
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
    <div className="mt-3"><Note>A broad area of similar results is less sensitive to tuning than one isolated peak. Check the choice on days the search never saw.</Note></div>
  </div>;
}
