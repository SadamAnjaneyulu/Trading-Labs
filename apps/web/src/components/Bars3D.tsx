"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { decimals, ticks } from "@/lib/ticks";
import { aim, Box3D, graphics, PROJECT, type Drawing, type Size } from "./Box3D";

const VERTEX = (tall: number) => `#version 300 es
in vec3 corner; in vec3 face; in vec3 stand; in vec3 paint;
uniform vec2 half_;
out vec3 color;
${PROJECT}
void main() {
  gl_Position = place(vec3(stand.xy + corner.xy * half_, corner.z * stand.z), ${tall.toFixed(3)}, 0.);
  // The top is lit and the sides are shaded, each side by its own amount, so single bars stand apart in a crowd.
  float light = face.z > .5 ? 1.22 : abs(face.x) > .5 ? .62 : .84;
  color = min(paint * light * mix(.72, 1., corner.z), 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 color; out vec4 shown;
void main() { shown = vec4(color, 1.); }`;

/** The top and four sides of a unit block, as corner and face direction. Nobody sees the underside. */
const BLOCK = (() => {
  const out: number[] = [];
  const quad = (c: number[][], n: number[]) => { for (const k of [0, 1, 2, 0, 2, 3]) out.push(...c[k], ...n); };
  quad([[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [0, 0, 1]);
  for (const s of [-1, 1]) {
    quad([[s, -1, 0], [s, 1, 0], [s, 1, 1], [s, -1, 1]], [s, 0, 0]);
    quad([[-1, s, 0], [1, s, 0], [1, s, 1], [-1, s, 1]], [0, s, 0]);
  }
  return new Float32Array(out);
})();

const watchTheme = (tell: () => void) => {
  const watch = new MutationObserver(tell);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => watch.disconnect();
};
/** Changes when the page turns light or dark, so colours read from the tokens are read again. */
export const useThemeName = () => useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme ?? "light", () => "light");

const token = (el: Element, name: string) => {
  const hex = getComputedStyle(el).getPropertyValue(`--color-${name}`).trim();
  return /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255) : [0.5, 0.5, 0.5];
};

export type Bars = {
  /** One list per step along the long side, one number per step along the short side. An empty place has no bar. */
  values: (number | null)[][];
  /** Which of `colors` a bar takes. */
  tone: (i: number, j: number) => number;
  /** Colour tokens from globals.css, by name. */
  colors: string[];
  /** A height per step along the long side, drawn as a line over the middle of the floor. */
  line?: number[];
};

function prepare(canvas: HTMLCanvasElement, { values, tone, colors }: Bars, box: Size, max: number): Drawing | null {
  const ready = graphics(canvas, VERTEX(box.tall), FRAGMENT);
  if (!ready) return null;
  const { gl, program } = ready, paint = colors.map((c) => token(canvas, c));
  const n = values.length, m = Math.max(1, ...values.map((v) => v.length)), list: number[] = [];
  values.forEach((row, i) => row.forEach((v, j) => {
    if (v == null || v <= 0) return;
    list.push(box.lx * ((2 * i + 1) / n - 1), box.ly * ((2 * j + 1) / m - 1), box.tall * Math.min(1, v / max), ...paint[tone(i, j)]);
  }));
  const vao = gl.createVertexArray(), block = gl.createBuffer(), each = gl.createBuffer();
  gl.bindVertexArray(vao);
  const feed = (buffer: WebGLBuffer | null, data: Float32Array, parts: [string, number][], step: number) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    parts.forEach(([name, from]) => {
      const at = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 24, from);
      gl.vertexAttribDivisor(at, step);
    });
  };
  feed(block, BLOCK, [["corner", 0], ["face", 12]], 0);
  feed(each, new Float32Array(list), [["stand", 0], ["paint", 12]], 1);
  const half = gl.getUniformLocation(program, "half_");
  return {
    free: () => { gl.deleteBuffer(block); gl.deleteBuffer(each); gl.deleteVertexArray(vao); },
    draw: (view) => {
      if (gl.isContextLost()) return;
      aim(gl, program, canvas, view);
      gl.bindVertexArray(vao);
      gl.uniform2f(half, (box.lx / n) * 0.8, (box.ly / m) * 0.8);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, BLOCK.length / 6, list.length / 6);
    },
  };
}

/** The place along an axis of `count` steps, from -half to half. */
const step = (k: number, count: number, half: number) => half * ((2 * k + 1) / count - 1);

/** Many blocks standing on a floor of two measures, with an optional line over them. `bars` must keep its identity between draws. */
export function Bars3D({ title, bars, size, start, names, unit, xTicks, yTicks, read, hint }: {
  title: string; bars: Bars; size: Size; start: { turn: number; tilt: number }; names: [string, string, string]; unit: string;
  xTicks: { k: number; text: string }[]; yTicks: { k: number; text: string }[]; read: (i: number, j: number) => string; hint: string;
}) {
  const { values, line } = bars, n = values.length, m = Math.max(1, ...values.map((v) => v.length));
  let most = 0;
  for (const row of values) for (const v of row) if (v != null && v > most) most = v;
  for (const v of line ?? []) if (v > most) most = v;
  const max = most * 1.04 || 1, theme = useThemeName();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the theme changes the colours read from the page
  const send = useCallback((canvas: HTMLCanvasElement) => prepare(canvas, bars, size, max), [bars, size, max, theme]);
  const [spot, setSpot] = useState<[number, number] | null>(null);
  const picked = spot && values[spot[0]]?.[spot[1]] != null ? spot : null;
  const X = (i: number) => step(i, n, size.lx), Y = (j: number) => step(j, m, size.ly), Z = (v: number) => size.tall * (v / max);
  const levels = ticks(0, max, 4), places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  return <Box3D title={title} size={size} start={start} names={names} prepare={send}
    xTicks={xTicks.map((t) => ({ at: X(t.k), text: t.text }))} yTicks={yTicks.map((t) => ({ at: Y(t.k), text: t.text }))}
    zTicks={levels.map((v) => ({ at: Z(v), text: v.toFixed(places) + unit }))}
    onPoint={(p, at) => {
      let best: [number, number] | null = null, gap = 24;
      values.forEach((row, i) => row.forEach((v, j) => {
        if (v == null) return;
        const q = at(X(i), Y(j), Z(v)), far = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
        if (far < gap) { gap = far; best = [i, j]; }
      }));
      if (best) setSpot(best);
    }}
    overlay={(at) => {
      const over = line?.map((v, i) => { const p = at(X(i), 0, Z(v)); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
      const end = line?.length ? at(X(line.length - 1), 0, Z(line[line.length - 1])) : null;
      const mark = picked && at(X(picked[0]), Y(picked[1]), Z(values[picked[0]][picked[1]]!));
      return <>
        {over && <><polyline points={over} fill="none" className="stroke-panel" strokeWidth="6" strokeLinejoin="round" /><polyline points={over} fill="none" className="stroke-text" strokeWidth="2.5" strokeLinejoin="round" /></>}
        {end && <><circle cx={end.x} cy={end.y} r="8" className="fill-panel stroke-text" strokeWidth="2.5" /><circle cx={end.x} cy={end.y} r="3" className="fill-text" /></>}
        {mark && <circle cx={mark.x} cy={mark.y} r="5" fill="none" className="stroke-text" strokeWidth="2.5" />}
      </>;
    }}
    readout={picked ? read(picked[0], picked[1]) : <span className="font-normal text-dim">{hint}</span>}
    without="This browser cannot draw the 3D bars. The plots below show the same days." />;
}
