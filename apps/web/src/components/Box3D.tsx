"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** How far the eye stands from the middle of the box, in the same unit as its sides. */
const EYE = 4.2;

/** Half the floor's width and depth, and the full height. */
export type Size = { lx: number; ly: number; tall: number };
export type Spot = { x: number; y: number };
/** Where a point of the box lands on the drawing, in pixels. */
export type Place = (u: number, v: number, h: number) => Spot;
export type Drawing = { draw: (view: { turn: number; tilt: number; W: number; H: number; size: number; middle: number }) => void; free: () => void };

/** The same projection as `Place`, for the graphics card. Call `place(spot, tall, lift)`; `lift` draws a point slightly in front. */
export const PROJECT = `uniform vec4 spin; uniform vec4 fit;
vec4 place(vec3 spot, float tall, float lift) {
  float right = spot.x * spin.x - spot.y * spin.y, front = spot.x * spin.y + spot.y * spin.x, up = spot.z - tall / 2.;
  float near = front * spin.z + up * spin.w, high = up * spin.z - front * spin.w;
  float w = (${EYE.toFixed(2)} - near) / ${EYE.toFixed(2)};
  return vec4(right * fit.x, high * fit.y + fit.z * w, (-near * .5 - lift) * w, w);
}`;

/** The compiled program of each canvas: live quotes bring new numbers every few seconds, but never new shaders. */
const programs = new WeakMap<WebGL2RenderingContext, WebGLProgram>();

/** The canvas ready to draw on, or null when this browser has no WebGL 2. */
export function graphics(canvas: HTMLCanvasElement, vertex: string, fragment: string) {
  const gl = typeof WebGL2RenderingContext === "undefined" ? null : canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl || gl.isContextLost()) return null;
  const had = programs.get(gl);
  if (had && gl.isProgram(had)) return { gl, program: had };
  const program = gl.createProgram()!;
  for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); gl.deleteShader(s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  programs.set(gl, program);
  return { gl, program };
}

/** Clears the canvas and sets the view. A turn is only these few numbers, so it keeps up with the hand. */
export function aim(gl: WebGL2RenderingContext, program: WebGLProgram, canvas: HTMLCanvasElement, { turn, tilt, W, H, size, middle }: Parameters<Drawing["draw"]>[0]) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(W * dpr), h = Math.round(H * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  const a = (turn * Math.PI) / 180, e = (tilt * Math.PI) / 180;
  gl.uniform4f(gl.getUniformLocation(program, "spin"), Math.cos(a), Math.sin(a), Math.cos(e), Math.sin(e));
  gl.uniform4f(gl.getUniformLocation(program, "fit"), (2 * size) / W, (2 * size) / H, 1 - (2 * middle) / H, 0);
  return dpr;
}

/** How far the box reaches from its middle at this tilt, over every turn, so it fills the space and never changes size as it spins. */
function extent(tilt: number, { lx, ly, tall }: Size) {
  const e = (tilt * Math.PI) / 180, reach = Math.hypot(lx, ly);
  let side = 0, above = 0, below = 0;
  for (let deg = 0; deg < 360; deg += 5) for (const up of [-tall / 2, tall / 2]) {
    const front = reach * Math.sin((deg * Math.PI) / 180), p = EYE / (EYE - (front * Math.cos(e) + up * Math.sin(e)));
    side = Math.max(side, Math.abs(reach * Math.cos((deg * Math.PI) / 180) * p));
    const high = (up * Math.cos(e) - front * Math.sin(e)) * p;
    above = Math.max(above, high); below = Math.max(below, -high);
  }
  return { side, above, below };
}

/** The drawn width in pixels, so labels keep their size on a phone. */
export function useWidth() {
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

type Tick = { at: number; text: string };

/**
 * A box with three marked axes that turns under the hand. The box and its words are SVG and what stands in it is
 * WebGL, both placed by the same sums. The walls are always the far ones, so the drawing can simply lie on top of them.
 * `prepare` sends the shapes to the graphics card, and runs again only when it is a new function.
 */
export function Box3D({ title, size: box, start, names: [xName, yName, zName], xTicks, yTicks, zTicks, prepare, overlay, onPoint, readout, without }: {
  title: string; size: Size; start: { turn: number; tilt: number }; names: [string, string, string]; xTicks: Tick[]; yTicks: Tick[]; zTicks: Tick[];
  prepare: (canvas: HTMLCanvasElement) => Drawing | null; overlay?: (at: Place, plain: boolean) => React.ReactNode;
  onPoint: (mouse: Spot, at: Place) => void; readout: React.ReactNode; without: string;
}) {
  const { lx, ly, tall } = box;
  const [{ turn, tilt }, setView] = useState(start);
  const [frame, W] = useWidth();
  const canvas = useRef<HTMLCanvasElement>(null), draw = useRef<Drawing | null>(null);
  const [plain, setPlain] = useState(false), [again, setAgain] = useState(0);
  const held = useRef<Spot | null>(null);

  const narrow = W < 560, H = Math.round(Math.max(lx > 0.8 ? 280 : 330, Math.min(620, W * 0.6)));
  const a = (turn * Math.PI) / 180, e = (tilt * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), ce = Math.cos(e), se = Math.sin(e);
  const { side, above, below } = useMemo(() => extent(tilt, { lx, ly, tall }), [tilt, lx, ly, tall]);
  const size = Math.min((W - (narrow ? 64 : 190)) / (2 * side), (H - 74) / (above + below));
  const middle = 24 + size * above + Math.max(0, H - 74 - size * (above + below)) / 2;

  useLayoutEffect(() => {
    if (!canvas.current) return;
    const made = prepare(canvas.current);
    draw.current = made;
    setPlain(!made);
    return () => { made?.free(); draw.current = null; };
  }, [prepare, again]);
  // The card can drop its memory, after sleep for one. The shapes are sent again when it comes back.
  useEffect(() => {
    const c = canvas.current, lost = (ev: Event) => ev.preventDefault(), back = () => setAgain((n) => n + 1);
    c?.addEventListener("webglcontextlost", lost);
    c?.addEventListener("webglcontextrestored", back);
    return () => { c?.removeEventListener("webglcontextlost", lost); c?.removeEventListener("webglcontextrestored", back); };
  }, []);
  useLayoutEffect(() => { draw.current?.draw({ turn, tilt, W, H, size, middle }); });

  const at: Place = (u, v, h) => {
    const front = u * sin + v * cos, up = h - tall / 2, p = EYE / (EYE - (front * ce + up * se));
    return { x: W / 2 + size * (u * cos - v * sin) * p, y: middle - size * (up * ce - front * se) * p };
  };
  const pts = (list: Spot[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const nearV = cos >= 0 ? ly : -ly, nearU = sin >= 0 ? lx : -lx;
  const beyond = (p: Spot, from: Spot, by: number) => {
    const len = Math.hypot(p.x - from.x, p.y - from.y) || 1;
    return { x: p.x + ((p.x - from.x) / len) * by, y: p.y + ((p.y - from.y) / len) * by + 5 };
  };
  const post = at(nearU, -nearV, 0).x < at(-nearU, nearV, 0).x ? [nearU, -nearV] : [-nearU, nearV];

  const words: { key: string; text: string; x: number; y: number; end?: boolean; bold?: boolean }[] = [];
  const wide = (n: { text: string; bold?: boolean }) => n.text.length * (n.bold ? 7 : 6.4) + 8;
  // A name that would cover one already placed is left out. Names near the edge are pulled back inside.
  const put = (n: (typeof words)[number]): boolean => {
    const half = wide(n) / 2, x = n.end ? n.x : Math.max(half, Math.min(W - half, n.x)), mid = (m: typeof n, mx: number) => (m.end ? mx - wide(m) / 2 : mx);
    const clear = !words.some((o) => Math.abs(o.y - n.y) < 15 && Math.abs(mid(o, o.x) - mid(n, x)) < (wide(o) + wide(n)) / 2);
    if (clear) words.push({ ...n, x });
    return clear;
  };
  const top = at(post[0], post[1], tall);
  words.push({ key: "zn", text: zName, bold: true, x: Math.max(wide({ text: zName, bold: true }) / 2 + 8, top.x), y: top.y - 14 });
  for (const t of zTicks) { const p = at(post[0], post[1], t.at); put({ key: "z" + t.at, text: t.text, x: p.x - 9, y: p.y + 4, end: true }); }
  for (const t of xTicks) put({ key: "x" + t.at, text: t.text, ...beyond(at(t.at, nearV, 0), at(t.at, -nearV, 0), 18) });
  for (const t of [...yTicks].reverse()) put({ key: "y" + t.at, text: t.text, ...beyond(at(nearU, t.at, 0), at(-nearU, t.at, 0), 20) });
  // The axis names go outside the numbers, as far out as it takes to miss them.
  const nameAxis = (key: string, text: string, p: Spot, from: Spot) => { for (let by = 38; by <= 74; by += 6) if (put({ key, text, bold: true, ...beyond(p, from, by) })) return; };
  nameAxis("xn", narrow ? xName.split(",")[0] : xName, at(0, nearV, 0), at(0, -nearV, 0));
  nameAxis("yn", narrow ? yName.split(" ")[0] : yName, at(nearU, 0, 0), at(-nearU, 0, 0));

  const point = (ev: React.PointerEvent<Element>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    onPoint({ x: ((ev.clientX - r.left) * W) / (r.width || W), y: ((ev.clientY - r.top) * H) / (r.height || H) }, at);
  };
  const drop = () => { held.current = null; };
  const slider = "min-w-0 grow accent-accent";
  return <div className="space-y-3">
    {/* A finger can turn it sideways and still scroll the page up and down. */}
    <div ref={frame} className="relative w-full touch-pan-y cursor-grab select-none active:cursor-grabbing" style={{ height: H }}
      onPointerDown={(ev) => { held.current = { x: ev.clientX, y: ev.clientY }; ev.currentTarget.setPointerCapture?.(ev.pointerId); point(ev); }}
      onPointerUp={drop} onPointerCancel={drop}
      onPointerMove={(ev) => {
        const from = held.current;
        if (!from) return point(ev);
        const dx = ev.clientX - from.x, dy = ev.pointerType === "touch" ? 0 : ev.clientY - from.y;
        held.current = { x: ev.clientX, y: ev.clientY };
        setView((v) => ({ turn: (v.turn - dx / 2.5 + 360) % 360, tilt: Math.max(5, Math.min(85, v.tilt + dy / 3)) }));
      }}>
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        <polygon points={pts([at(-lx, -ly, 0), at(lx, -ly, 0), at(lx, ly, 0), at(-lx, ly, 0)])} className="fill-desk stroke-line-strong" />
        {[[[-lx, -nearV], [lx, -nearV]], [[-nearU, -ly], [-nearU, ly]]].map(([p, q], k) =>
          <polygon key={k} points={pts([at(p[0], p[1], 0), at(q[0], q[1], 0), at(q[0], q[1], tall), at(p[0], p[1], tall)])} className="fill-desk stroke-line-strong" />)}
        <g className="stroke-line">
          {xTicks.map((t) => <polyline key={"x" + t.at} fill="none" points={pts([at(t.at, nearV, 0), at(t.at, -nearV, 0), at(t.at, -nearV, tall)])} />)}
          {yTicks.map((t) => <polyline key={"y" + t.at} fill="none" points={pts([at(nearU, t.at, 0), at(-nearU, t.at, 0), at(-nearU, t.at, tall)])} />)}
          {zTicks.map((t) => <polyline key={"z" + t.at} fill="none" points={pts([at(nearU, -nearV, t.at), at(-nearU, -nearV, t.at), at(-nearU, nearV, t.at)])} />)}
        </g>
      </svg>
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${W} ${H}`} aria-hidden>
        {overlay?.(at, plain)}
        {words.map((n) => <text key={n.key} x={n.x} y={n.y} textAnchor={n.end ? "end" : "middle"} className={`num text-[13px] ${n.bold ? "fill-text font-semibold" : "fill-dim"}`}>{n.text}</text>)}
      </svg>
    </div>
    <p className="num text-center text-[15px] font-medium">{readout}</p>
    {plain && <p className="hint text-center">{without} <button type="button" className="cursor-pointer underline" onClick={() => setAgain(again + 1)}>Try again</button></p>}
    <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-x-6 gap-y-2 text-[14.5px] text-dim">
      <label className="flex min-w-56 flex-1 items-center gap-3">Turn<input type="range" className={slider} min={0} max={360} value={Math.round(turn)} onChange={(ev) => setView({ tilt, turn: Number(ev.target.value) })} /><span className="num w-10 text-right">{Math.round(turn)}°</span></label>
      <label className="flex min-w-56 flex-1 items-center gap-3">Tilt<input type="range" className={slider} min={5} max={85} value={Math.round(tilt)} onChange={(ev) => setView({ turn, tilt: Number(ev.target.value) })} /><span className="num w-10 text-right">{Math.round(tilt)}°</span></label>
      <button type="button" className="btn btn-sm" onClick={() => setView(start)}>Reset view</button>
    </div>
  </div>;
}
