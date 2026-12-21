"use client";

import { useEffect, useState } from "react";
import type { Grid } from "@/lib/charts";
import { num, pct01 } from "@/lib/format";

export function Snapshot({ data, name }: { data: unknown; name: string }) {
  return <button className="btn btn-sm" onClick={() => {
    const a = document.createElement("a");
    a.download = name + ".json";
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ schema: "Trading Labs charts v1", data }, null, 2)], { type: "application/json" }));
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }}>Download numbers &amp; settings</button>;
}

export function LinePlot({ title, labels, values, percent, hint }: {
  title: string; labels: string[]; values: (number | null)[]; percent?: boolean; hint?: string;
}) {
  const [focus, setFocus] = useState<number | null>(null);
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!valid.length) return <p className="hint">{title} needs more observations or nonzero variation.</p>;
  const max = Math.max(...valid), min = Math.min(...valid);
  const x = (i: number) => 1000*i / Math.max(1, values.length-1);
  const y = (v: number) => 148 - 136*(v-min)/(max-min || 1);
  const path = values.map((v, i) => v == null ? "" : `${values[i-1] == null ? "M" : "L"}${x(i)},${y(v)}`).join(" ");
  const fmt = (v: number | null) => percent ? pct01(v, 2) : num(v);
  const k = Math.min(values.length-1, focus ?? values.length-1);
  return <figure className="min-w-0 space-y-2">
    <figcaption className="flex flex-wrap items-baseline justify-between gap-1">
      <span className="font-medium">{title}</span><span className="num text-sm text-dim">{labels[k]} · {fmt(values[k])}</span>
    </figcaption>
    <div className="flex gap-2">
      <div className="num flex flex-col justify-between py-1 text-xs text-mute"><span>{fmt(max)}</span><span>{fmt(min)}</span></div>
      <svg className="h-36 min-w-0 grow overflow-visible" viewBox="0 0 1000 160" preserveAspectRatio="none"
        role="img" aria-label={title} onPointerMove={e => {
          const r = e.currentTarget.getBoundingClientRect();
          setFocus(Math.max(0, Math.round((e.clientX - r.left) / r.width * (values.length-1))));
        }}>
        {[12, 80, 148].map(v => <line key={v} y1={v} y2={v} x2="1000" className="stroke-line" />)}
        {min < 0 && max > 0 && <line x2="1000" y1={y(0)} y2={y(0)} className="stroke-mute" strokeDasharray="4 6" />}
        <path d={path} className="stroke-text" strokeWidth="1.75" fill="none" vectorEffect="non-scaling-stroke" />
        <line x1={x(k)} x2={x(k)} y2="160" className="stroke-mute" vectorEffect="non-scaling-stroke" />
        {values[k] != null && <circle cx={x(k)} cy={y(values[k])} r="3.5" className="fill-text" />}
      </svg>
    </div>
    <div className="num flex gap-2 text-xs text-mute">
      {labels[0]}<input type="range" className="min-w-0 flex-1 accent-text" aria-label={"Inspect " + title} min={0} max={values.length-1} value={k} onChange={e => setFocus(Number(e.target.value))} />{labels.at(-1)}
    </div>
    {hint && <p className="hint">{hint}</p>}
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
  const palette = [[31,41,110],[37,99,235],[13,148,136],[234,179,8],[249,115,22]];
  const color = (v: number) => {
    const t = scale(v) * (palette.length-1), i = Math.min(palette.length-2, Math.floor(t)), f = t-i;
    const rgb = palette[i].map((n,k) => Math.round(n+(palette[i+1][k]-n)*f));
    return `rgb(${rgb.join(" ")})`;
  };
  const textColor = (v: number) => scale(v) >= .5 ? "#05080d" : "#fff";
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
  return <section className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{title}</h3>
      <div className="flex gap-2">{["2D heatmap","3D surface"].map((name,i) =>
        <button className={view === !!i ? "btn btn-sm" : "btn-ghost btn-sm"} aria-pressed={view === !!i} key={name} onClick={() => setView(!!i)}>{name}</button>)}</div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
      <span>{yName} ↓ · {xName} → · {unit || title} ↑</span>
      <span className="num flex items-center gap-2" aria-label={`Color scale ${legend(min,true)} to ${legend(max,false)}`}>
        <span className="grid min-w-48 gap-1">
          <span className="h-2 rounded" style={{background:min === max ? color(min) : "linear-gradient(to right,"+palette.map(c => "rgb("+c.join(" ")+")").join(",")+")"}} />
          <span className="flex justify-between gap-3"><span>{legend(min,true)}</span><span>{num(min+(max-min)/2)}{unit}</span><span>{legend(max,false)}</span></span>
        </span>
      </span>
    </div>
    {view && <>
      <svg className="mx-auto w-full max-w-3xl" viewBox="0 -40 760 455" role="img" aria-label={title + " surface"}>
        {y.map((_, i) => <line key={i} x1={project(i,0).x} y1={project(i,0).y} x2={project(i,x.length-1).x} y2={project(i,x.length-1).y} className="stroke-line-strong" />)}
        {x.map((_, j) => <line key={j} x1={project(0,j).x} y1={project(0,j).y} x2={project(y.length-1,j).x} y2={project(y.length-1,j).y} className="stroke-line-strong" />)}
        {faces.map(({i,j,v}) => <polygon key={`face-${i}-${j}`} points={[point(i,j), point(i+1,j), point(i+1,j+1), point(i,j+1)].join(" ")}
          stroke="#172033" strokeOpacity=".52" strokeWidth=".8" fill={color(v)} onPointerMove={() => setSpot(label(i,j))} />)}
        {vertices.map(({ i, j, v, x: cx, y: cy }) => <g key={i+"-"+j}>
          <circle cx={cx} cy={cy-150*scale(v)} r="3.5" fill={color(v)} stroke="#fff" strokeWidth="1.4" onPointerMove={() => setSpot(label(i,j))} onClick={() => setSpot(label(i,j))}>
            <title>{label(i,j)}</title></circle>
        </g>)}
        {[[0,0],[0,x.length-1],[y.length-1,0],[y.length-1,x.length-1]].map(([i,j]) =>
          <text key={i+"-"+j} x={project(i,j).x} y={project(i,j).y+22} textAnchor="middle" className="fill-dim text-sm">{x[j]} / {y[i]}</text>)}
      </svg>
      <label className="flex items-center gap-3 text-sm">Rotate
        <input type="range" className="grow accent-text" min={0} max={360} value={angle} onChange={e => setAngle(Number(e.target.value))} />{angle}°
      </label>
      <p className="hint">Corners show {xName} / {yName}. Faces connect adjacent observations. Use the table for exact values and gaps.</p>
    </>}
    <p className="num text-sm">{spot || "Inspect any cell for its coordinates."}</p>
    <div className="table-scroll max-h-80 overflow-auto rounded border border-line">
      <table className="table"><thead><tr><th>{yName} / {xName}</th>{x.map(v => <th key={v} className="text-right">{v}</th>)}</tr></thead>
        <tbody>{z.map((row,i) => <tr key={y[i]}><td className="sticky left-0 bg-panel">{y[i]}</td>{row.map((v,j) =>
          <td key={x[j]} className="num" title={label(i,j)} onPointerMove={() => setSpot(label(i,j))} onClick={() => setSpot(label(i,j))}
            style={v == null ? {} : { background: color(v), color: textColor(v) }}>{v == null ? "—" : `${num(v)}${unit}`}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {isIv && <p className="hint">Higher implied volatility means options price in larger moves. Blue shows lower IV and orange shows higher IV on this scale. Blank cells have no quote.</p>}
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
    <p className="hint mt-2">A broad area of similar results is less sensitive to tuning than an isolated peak. Validate the choice on unseen data.</p>
  </div>;
}
