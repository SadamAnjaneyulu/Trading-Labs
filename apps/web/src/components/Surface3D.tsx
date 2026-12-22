"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { heatCss, heatRgb, type Heat } from "@/lib/heat";
import type { Solid } from "@/lib/solid";
import { decimals, ticks } from "@/lib/ticks";

/** Half the floor's width and depth, the full height, and how far the eye stands, all in the same unit. */
const LX = 0.6, LY = 0.6, TALL = 0.78, EYE = 4.2;
const START = { turn: 40, tilt: 24 };

const VERTEX = `#version 300 es
in vec3 spot; in float level; in vec3 normal; in float line;
uniform vec4 spin; uniform vec4 fit; uniform float dot_;
out float heat; out float shade; out float row; out float across;
void main() {
  float right = spot.x * spin.x - spot.y * spin.y, front = spot.x * spin.y + spot.y * spin.x, up = spot.z - ${(TALL / 2).toFixed(3)};
  float near = front * spin.z + up * spin.w, high = up * spin.z - front * spin.w;
  float w = (${EYE.toFixed(2)} - near) / ${EYE.toFixed(2)};
  gl_Position = vec4(right * fit.x, high * fit.y + fit.z * w, (-near * .5 - dot_ * .012) * w, w);
  gl_PointSize = fit.w;
  heat = level; row = line; across = spot.x;
  // One lamp fixed to the box, so a slope keeps its shade as the box turns.
  shade = .84 + .2 * abs(dot(normalize(normal), normalize(vec3(-.45, .35, .82))));
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in float heat; in float shade; in float row; in float across;
uniform sampler2D ramp; uniform float dot_; uniform float forward;
out vec4 color;
void main() {
  vec3 c = texture(ramp, vec2(heat, .5)).rgb;
  if (dot_ > .5) {
    float d = length(gl_PointCoord - .5) * 2.;
    if (d > 1.) discard;
    color = vec4(d > .62 ? vec3(.04) : c, 1.);
    return;
  }
  c = min(c * shade, 1.);
  // A thin line along every quoted expiry, the same width on screen however the box is turned.
  c = mix(c, vec3(.03), .55 * (1. - smoothstep(.4, 1.5, abs(row - round(row)) / fwidth(row))));
  if (forward > -9.) c = mix(c, vec3(1.), .9 * (1. - smoothstep(.7, 1.8, abs(across - forward) / fwidth(across))));
  color = vec4(c, 1.);
}`;

type Drawing = { draw: (view: { turn: number; tilt: number; W: number; H: number; size: number; middle: number }) => void; free: () => void };

/** The compiled program of each canvas: live quotes bring new numbers every few seconds, but never new shaders. */
const programs = new WeakMap<WebGL2RenderingContext, WebGLProgram>();
function compiled(gl: WebGL2RenderingContext): WebGLProgram | null {
  const had = programs.get(gl);
  if (had && gl.isProgram(had)) return had;
  const program = gl.createProgram()!;
  for (const [kind, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); gl.deleteShader(s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  programs.set(gl, program);
  return program;
}

const lift = (t: number) => TALL * (0.06 + 0.94 * t);

/** Sends the sheet to the graphics card once. After that a turn is only four numbers, so it keeps up with the hand. */
function prepare(canvas: HTMLCanvasElement, solid: Solid, scale: (v: number) => number, heat: Heat): Drawing | null {
  const gl = typeof WebGL2RenderingContext === "undefined" ? null : canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl || gl.isContextLost()) return null;
  const { xs, ys, z, line, dots, forward } = solid, n = xs.length;
  const program = compiled(gl);
  if (!program) return null;

  const px = (x: number) => LX * (2 * x - 1), py = (y: number) => LY * (2 * y - 1), pz = (v: number) => lift(scale(v));
  const data = new Float32Array((n * ys.length + dots.length) * 8);
  const slope = (a: number | null | undefined, b: number | null | undefined, m: number, da: number, db: number) =>
    a != null && b != null ? (pz(b) - pz(a)) / (da + db || 1) : a != null ? (pz(m) - pz(a)) / (da || 1) : b != null ? (pz(b) - pz(m)) / (db || 1) : 0;
  ys.forEach((y, i) => xs.forEach((x, j) => {
    const v = z[i][j];
    if (v == null) return;
    const sx = slope(z[i][j - 1], z[i][j + 1], v, px(x) - px(xs[j - 1] ?? x), px(xs[j + 1] ?? x) - px(x));
    const sy = slope(z[i - 1]?.[j], z[i + 1]?.[j], v, py(y) - py(ys[i - 1] ?? y), py(ys[i + 1] ?? y) - py(y));
    data.set([px(x), py(y), pz(v), scale(v), -sx, -sy, 1, line[i]], (i * n + j) * 8);
  }));
  dots.forEach((d, k) => data.set([px(d.x), py(d.y), pz(d.v), scale(d.v), 0, 0, 1, 0], (n * ys.length + k) * 8));
  const faces: number[] = [];
  for (let i = 0; i + 1 < ys.length; i++) for (let j = 0; j + 1 < n; j++) {
    if (z[i][j] == null || z[i][j + 1] == null || z[i + 1][j] == null || z[i + 1][j + 1] == null) continue;
    const a = i * n + j;
    faces.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const points = gl.createBuffer(), order = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (const [name, size, from] of [["spot", 3, 0], ["level", 1, 3], ["normal", 3, 4], ["line", 1, 7]] as const) {
    const at = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, 32, from * 4);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(faces), gl.STATIC_DRAW);
  const ramp = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, ramp);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(Array.from({ length: 256 }, (_, k) => [...heatRgb(heat, k / 255), 255]).flat()));
  for (const [what, how] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, what, how);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const spin = at("spin"), fit = at("fit"), dot = at("dot_"), mark = at("forward");

  const free = () => { gl.deleteBuffer(points); gl.deleteBuffer(order); gl.deleteVertexArray(vao); gl.deleteTexture(ramp); };
  return { free, draw: ({ turn, tilt, W, H, size, middle }) => {
    if (gl.isContextLost()) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(W * dpr), h = Math.round(H * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.bindTexture(gl.TEXTURE_2D, ramp);
    const a = (turn * Math.PI) / 180, e = (tilt * Math.PI) / 180;
    gl.uniform4f(spin, Math.cos(a), Math.sin(a), Math.cos(e), Math.sin(e));
    gl.uniform4f(fit, (2 * size) / W, (2 * size) / H, 1 - (2 * middle) / H, 4.6 * dpr);
    gl.uniform1f(mark, forward == null ? -10 : px(forward));
    gl.uniform1f(dot, 0);
    gl.drawElements(gl.TRIANGLES, faces.length, gl.UNSIGNED_INT, 0);
    gl.uniform1f(dot, 1);
    gl.drawArrays(gl.POINTS, n * ys.length, dots.length);
  } };
}

/** How far the box reaches from its middle at this tilt, over every turn, so it fills the space and never changes size as it spins. */
function extent(tilt: number) {
  const e = (tilt * Math.PI) / 180, reach = Math.hypot(LX, LY);
  let side = 0, above = 0, below = 0;
  for (let deg = 0; deg < 360; deg += 5) for (const up of [-TALL / 2, TALL / 2]) {
    const front = reach * Math.sin((deg * Math.PI) / 180), p = EYE / (EYE - (front * Math.cos(e) + up * Math.sin(e)));
    side = Math.max(side, Math.abs(reach * Math.cos((deg * Math.PI) / 180) * p));
    const high = (up * Math.cos(e) - front * Math.sin(e)) * p;
    above = Math.max(above, high); below = Math.max(below, -high);
  }
  return { side, above, below };
}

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

/**
 * A smooth sheet in a box with three marked axes. The box and its words are SVG and the sheet is WebGL, both placed
 * by the same sums. The walls are always the far ones, so the sheet can simply lie on top of them.
 */
export function Surface3D({ solid, title, heat, scale, range }: { solid: Solid; title: string; heat: Heat; scale: (v: number) => number; range: [number, number] }) {
  const [{ turn, tilt }, setView] = useState(START);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [box, W] = useWidth();
  const canvas = useRef<HTMLCanvasElement>(null), draw = useRef<Drawing | null>(null);
  const [plain, setPlain] = useState(false), [again, setAgain] = useState(0);
  const held = useRef<{ x: number; y: number } | null>(null);

  const narrow = W < 560, H = Math.round(Math.max(330, Math.min(620, W * 0.6)));
  const a = (turn * Math.PI) / 180, e = (tilt * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), ce = Math.cos(e), se = Math.sin(e);
  const { side, above, below } = useMemo(() => extent(tilt), [tilt]);
  const size = Math.min((W - (narrow ? 64 : 190)) / (2 * side), (H - 74) / (above + below));
  const middle = 24 + size * above + Math.max(0, H - 74 - size * (above + below)) / 2;

  // Send the sheet again only when the numbers or the colours change, never for a turn.
  const low = range[0], high = range[1];
  useLayoutEffect(() => {
    if (!canvas.current) return;
    const made = prepare(canvas.current, solid, scale, heat);
    draw.current = made;
    setPlain(!made);
    return () => { made?.free(); draw.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `scale` is made of low and high
  }, [solid, heat, low, high, again]);
  // The card can drop its memory, after sleep for one. The sheet is sent again when it comes back.
  useEffect(() => {
    const c = canvas.current, lost = (ev: Event) => ev.preventDefault(), back = () => setAgain((n) => n + 1);
    c?.addEventListener("webglcontextlost", lost);
    c?.addEventListener("webglcontextrestored", back);
    return () => { c?.removeEventListener("webglcontextlost", lost); c?.removeEventListener("webglcontextrestored", back); };
  }, []);
  useLayoutEffect(() => { draw.current?.draw({ turn, tilt, W, H, size, middle }); });

  type P = { x: number; y: number };
  const at = (u: number, v: number, h: number): P => {
    const front = u * sin + v * cos, up = h - TALL / 2, p = EYE / (EYE - (front * ce + up * se));
    return { x: W / 2 + size * (u * cos - v * sin) * p, y: middle - size * (up * ce - front * se) * p };
  };
  const px = (x: number) => LX * (2 * x - 1), py = (y: number) => LY * (2 * y - 1);
  const pts = (list: P[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const line = (p: P, q: P) => ({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });
  const nearV = cos >= 0 ? LY : -LY, nearU = sin >= 0 ? LX : -LX;
  const beyond = (p: P, from: P, by: number) => {
    const len = Math.hypot(p.x - from.x, p.y - from.y) || 1;
    return { x: p.x + ((p.x - from.x) / len) * by, y: p.y + ((p.y - from.y) / len) * by + 5 };
  };
  const levels = ticks(low, high, 5), places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  const post = at(nearU, -nearV, 0).x < at(-nearU, nearV, 0).x ? [nearU, -nearV] : [-nearU, nearV];

  const names: { key: string; text: string; x: number; y: number; end?: boolean; bold?: boolean }[] = [];
  const wide = (n: { text: string; bold?: boolean }) => n.text.length * (n.bold ? 7 : 6.4) + 8;
  // A name that would cover one already placed is left out. Names near the edge are pulled back inside.
  const put = (n: (typeof names)[number]): boolean => {
    const half = wide(n) / 2, x = n.end ? n.x : Math.max(half, Math.min(W - half, n.x)), mid = (m: typeof n, mx: number) => (m.end ? mx - wide(m) / 2 : mx);
    const clear = !names.some((o) => Math.abs(o.y - n.y) < 15 && Math.abs(mid(o, o.x) - mid(n, x)) < (wide(o) + wide(n)) / 2);
    if (clear) names.push({ ...n, x });
    return clear;
  };
  const top = at(post[0], post[1], TALL);
  names.push({ key: "zn", text: `${solid.zName}${solid.unit && `, ${solid.unit}`}`, bold: true, x: Math.max(wide({ text: solid.zName, bold: true }) / 2 + 8, top.x), y: top.y - 14 });
  for (const v of levels) { const p = at(post[0], post[1], lift(scale(v))); put({ key: "z" + v, text: `${v.toFixed(places)}${solid.unit}`, x: p.x - 9, y: p.y + 4, end: true }); }
  for (const t of solid.xTicks) put({ key: "x" + t.at, text: t.text, ...beyond(at(px(t.at), nearV, 0), at(px(t.at), -nearV, 0), 18) });
  for (const t of [...solid.yTicks].reverse()) put({ key: "y" + t.at, text: t.text, ...beyond(at(nearU, py(t.at), 0), at(-nearU, py(t.at), 0), 20) });
  // The axis names go outside the numbers, as far out as it takes to miss them.
  const nameAxis = (key: string, text: string, p: P, from: P) => { for (let by = 38; by <= 74; by += 6) if (put({ key, text, bold: true, ...beyond(p, from, by) })) return; };
  nameAxis("xn", narrow ? solid.xName.split(",")[0] : solid.xName, at(0, nearV, 0), at(0, -nearV, 0));
  nameAxis("yn", narrow ? solid.yName.split(" ")[0] : solid.yName, at(nearU, 0, 0), at(-nearU, 0, 0));

  const place = (d: { x: number; y: number; v: number }) => at(px(d.x), py(d.y), lift(scale(d.v)));
  const picked = spot && solid.dots.find((d) => d.x === spot.x && d.y === spot.y), mark = picked && place(picked);
  const point = (ev: React.PointerEvent<Element>) => {
    const r = ev.currentTarget.getBoundingClientRect(), mx = ((ev.clientX - r.left) * W) / (r.width || W), my = ((ev.clientY - r.top) * H) / (r.height || H);
    let best = null, gap = 34;
    for (const d of solid.dots) { const p = place(d), far = Math.hypot(p.x - mx, p.y - my); if (far < gap) { gap = far; best = d; } }
    if (best) setSpot({ x: best.x, y: best.y });
  };
  const drop = () => { held.current = null; };
  const slider = "min-w-0 grow accent-accent";
  return <div className="space-y-3">
    {/* A finger can turn it sideways and still scroll the page up and down. */}
    <div ref={box} className="relative w-full touch-pan-y cursor-grab select-none active:cursor-grabbing" style={{ height: H }}
      onPointerDown={(ev) => { held.current = { x: ev.clientX, y: ev.clientY }; ev.currentTarget.setPointerCapture?.(ev.pointerId); point(ev); }}
      onPointerUp={drop} onPointerCancel={drop}
      onPointerMove={(ev) => {
        const from = held.current;
        if (!from) return point(ev);
        const dx = ev.clientX - from.x, dy = ev.pointerType === "touch" ? 0 : ev.clientY - from.y;
        held.current = { x: ev.clientX, y: ev.clientY };
        setView((v) => ({ turn: (v.turn - dx / 2.5 + 360) % 360, tilt: Math.max(5, Math.min(85, v.tilt + dy / 3)) }));
      }}>
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title + " surface"}>
        <polygon points={pts([at(-LX, -LY, 0), at(LX, -LY, 0), at(LX, LY, 0), at(-LX, LY, 0)])} className="fill-desk stroke-line-strong" />
        {[[[-LX, -nearV], [LX, -nearV]], [[-nearU, -LY], [-nearU, LY]]].map(([p, q], k) =>
          <polygon key={k} points={pts([at(p[0], p[1], 0), at(q[0], q[1], 0), at(q[0], q[1], TALL), at(p[0], p[1], TALL)])} className="fill-desk stroke-line-strong" />)}
        <g className="stroke-line">
          {solid.xTicks.map((t) => <polyline key={"x" + t.at} fill="none" points={pts([at(px(t.at), nearV, 0), at(px(t.at), -nearV, 0), at(px(t.at), -nearV, TALL)])} />)}
          {solid.yTicks.map((t) => <polyline key={"y" + t.at} fill="none" points={pts([at(nearU, py(t.at), 0), at(-nearU, py(t.at), 0), at(-nearU, py(t.at), TALL)])} />)}
          {levels.map((v) => <polyline key={"z" + v} fill="none" points={pts([at(nearU, -nearV, lift(scale(v))), at(-nearU, -nearV, lift(scale(v))), at(-nearU, nearV, lift(scale(v)))])} />)}
        </g>
      </svg>
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <svg className="absolute inset-0 size-full" viewBox={`0 0 ${W} ${H}`} aria-hidden>
        {plain && solid.dots.map((d) => { const p = place(d); return <circle key={d.label} cx={p.x} cy={p.y} r="3" fill={heatCss(heat, scale(d.v))} />; })}
        {names.map((n) => <text key={n.key} x={n.x} y={n.y} textAnchor={n.end ? "end" : "middle"} className={`num text-[13px] ${n.bold ? "fill-text font-semibold" : "fill-dim"}`}>{n.text}</text>)}
        {picked && mark && <>
          <line {...line(mark, at(px(picked.x), py(picked.y), 0))} className="stroke-text" strokeDasharray="3 3" />
          <circle cx={mark.x} cy={mark.y} r="6" fill={heatCss(heat, scale(picked.v))} className="stroke-text" strokeWidth="2" />
        </>}
      </svg>
    </div>
    <p className="num text-center text-[15px] font-medium">{picked ? picked.label : <span className="font-normal text-dim">Point at the surface to read a quote. Drag to turn it.</span>}</p>
    {plain && <p className="hint text-center">This browser cannot draw the sheet, so only the measured points show. <button type="button" className="cursor-pointer underline" onClick={() => setAgain(again + 1)}>Try again</button></p>}
    <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-x-6 gap-y-2 text-[14.5px] text-dim">
      <label className="flex min-w-56 flex-1 items-center gap-3">Turn<input type="range" className={slider} min={0} max={360} value={Math.round(turn)} onChange={(ev) => setView({ tilt, turn: Number(ev.target.value) })} /><span className="num w-10 text-right">{Math.round(turn)}°</span></label>
      <label className="flex min-w-56 flex-1 items-center gap-3">Tilt<input type="range" className={slider} min={5} max={85} value={Math.round(tilt)} onChange={(ev) => setView({ turn, tilt: Number(ev.target.value) })} /><span className="num w-10 text-right">{Math.round(tilt)}°</span></label>
      <button type="button" className="btn btn-sm" onClick={() => setView(START)}>Reset view</button>
    </div>
  </div>;
}
