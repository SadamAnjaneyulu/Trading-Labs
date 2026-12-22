"use client";

import { useCallback, useState } from "react";
import { heatCss, heatRgb, type Heat } from "@/lib/heat";
import type { Solid } from "@/lib/solid";
import { decimals, ticks } from "@/lib/ticks";
import { aim, Box3D, graphics, PROJECT, type Drawing } from "./Box3D";

const LX = 0.6, LY = 0.6, TALL = 0.78, BOX = { lx: LX, ly: LY, tall: TALL };
const START = { turn: 40, tilt: 24 };

const VERTEX = `#version 300 es
in vec3 spot; in float level; in vec3 normal; in float line;
uniform float dot_; uniform float point;
out float heat; out float shade; out float row; out float across;
${PROJECT}
void main() {
  gl_Position = place(spot, ${TALL.toFixed(3)}, dot_ * .012);
  gl_PointSize = point;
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

const lift = (t: number) => TALL * (0.06 + 0.94 * t);

/** Sends the sheet to the graphics card once. After that a turn is only four numbers, so it keeps up with the hand. */
function prepare(canvas: HTMLCanvasElement, solid: Solid, scale: (v: number) => number, heat: Heat): Drawing | null {
  const ready = graphics(canvas, VERTEX, FRAGMENT);
  if (!ready) return null;
  const { gl, program } = ready;
  const { xs, ys, z, line, dots, forward } = solid, n = xs.length;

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
  const dot = at("dot_"), mark = at("forward"), point = at("point");

  const free = () => { gl.deleteBuffer(points); gl.deleteBuffer(order); gl.deleteVertexArray(vao); gl.deleteTexture(ramp); };
  return { free, draw: (view) => {
    if (gl.isContextLost()) return;
    const dpr = aim(gl, program, canvas, view);
    gl.bindVertexArray(vao);
    gl.bindTexture(gl.TEXTURE_2D, ramp);
    gl.uniform1f(point, 4.6 * dpr);
    gl.uniform1f(mark, forward == null ? -10 : px(forward));
    gl.uniform1f(dot, 0);
    gl.drawElements(gl.TRIANGLES, faces.length, gl.UNSIGNED_INT, 0);
    gl.uniform1f(dot, 1);
    gl.drawArrays(gl.POINTS, n * ys.length, dots.length);
  } };
}

/** A smooth sheet over a floor of two measures, turned by hand. */
export function Surface3D({ solid, title, heat, scale, range }: { solid: Solid; title: string; heat: Heat; scale: (v: number) => number; range: [number, number] }) {
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [low, high] = range;
  // The sheet is sent again only when the numbers or the colours change, never for a turn.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `scale` is made of low and high
  const send = useCallback((canvas: HTMLCanvasElement) => prepare(canvas, solid, scale, heat), [solid, heat, low, high]);
  const px = (x: number) => LX * (2 * x - 1), py = (y: number) => LY * (2 * y - 1);
  const levels = ticks(low, high, 5), places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  const picked = spot && solid.dots.find((d) => d.x === spot.x && d.y === spot.y);
  const top = (d: { x: number; y: number; v: number }) => [px(d.x), py(d.y), lift(scale(d.v))] as const;
  return <Box3D title={title + " surface"} size={BOX} start={START} prepare={send}
    names={[solid.xName, solid.yName, `${solid.zName}${solid.unit && `, ${solid.unit}`}`]}
    xTicks={solid.xTicks.map((t) => ({ at: px(t.at), text: t.text }))} yTicks={solid.yTicks.map((t) => ({ at: py(t.at), text: t.text }))}
    zTicks={levels.map((v) => ({ at: lift(scale(v)), text: `${v.toFixed(places)}${solid.unit}` }))}
    onPoint={(m, at) => {
      let best = null, gap = 34;
      for (const d of solid.dots) { const p = at(...top(d)), far = Math.hypot(p.x - m.x, p.y - m.y); if (far < gap) { gap = far; best = d; } }
      if (best) setSpot({ x: best.x, y: best.y });
    }}
    overlay={(at, plain) => {
      const mark = picked && at(...top(picked)), foot = picked && at(px(picked.x), py(picked.y), 0);
      return <>
        {plain && solid.dots.map((d) => { const p = at(...top(d)); return <circle key={d.label} cx={p.x} cy={p.y} r="3" fill={heatCss(heat, scale(d.v))} />; })}
        {picked && mark && foot && <>
          <line x1={mark.x} y1={mark.y} x2={foot.x} y2={foot.y} className="stroke-text" strokeDasharray="3 3" />
          <circle cx={mark.x} cy={mark.y} r="6" fill={heatCss(heat, scale(picked.v))} className="stroke-text" strokeWidth="2" />
        </>}
      </>;
    }}
    readout={picked ? picked.label : <span className="font-normal text-dim">Point at the surface to read a quote. Drag to turn it.</span>}
    without="This browser cannot draw the sheet, so only the measured points show." />;
}
