/** Turns quotes or test results into a smooth sheet for the 3D view. Pure. */
import type { Grid } from "./charts";
import type { AnalyzedSlice } from "./live/types";
import { ticks } from "./ticks";

export type Dot = { x: number; y: number; v: number; label: string };
type Tick = { at: number; text: string };
/** `xs` and `ys` run 0 to 1 along the floor. `line` counts the measured rows, whole where one lies. A null is a hole. */
export type Solid = {
  xs: number[]; ys: number[]; line: number[]; z: (number | null)[][]; dots: Dot[];
  xTicks: Tick[]; yTicks: Tick[]; xName: string; yName: string; zName: string; unit: string;
  /** Where the forward price runs along the floor. */
  forward?: number;
};
type Curve = (x: number) => number | null;
type Row = { at: number; days?: number; text: string; f: Curve };

/**
 * A curve through every point that never swings past its neighbours (Fritsch and Carlson's monotone cubic).
 * Outside the points, and between points on either side of a missing one, it has no value.
 */
export function curve(x: number[], y: (number | null)[], smooth = true): Curve {
  const n = x.length;
  const slope = x.slice(1).map((v, i) => (y[i] == null || y[i + 1] == null ? null : (y[i + 1]! - y[i]!) / (v - x[i])));
  const tangent = x.map((_, i) => {
    const a = slope[i - 1] ?? null, b = slope[i] ?? null;
    if (a == null || b == null) return a ?? b ?? 0;
    if (a * b <= 0) return 0;
    const h = x[i] - x[i - 1], k = x[i + 1] - x[i];
    return (3 * (h + k)) / ((2 * k + h) / a + (k + 2 * h) / b);
  });
  return (at) => {
    if (at < x[0] || at > x[n - 1]) return null;
    let i = 0;
    while (i < n - 2 && at > x[i + 1]) i++;
    if (at === x[i]) return y[i];
    if (at === x[i + 1]) return y[i + 1];
    if (slope[i] == null) return null;
    const h = x[i + 1] - x[i], t = (at - x[i]) / h, a = y[i]!, b = y[i + 1]!;
    if (!smooth) return a + (b - a) * t;
    return a * (1 + 2 * t) * (1 - t) ** 2 + h * tangent[i] * t * (1 - t) ** 2 + b * t * t * (3 - 2 * t) + h * tangent[i + 1] * t * t * (t - 1);
  };
}

/** Between two expiries, total variance (volatility squared times time) moves in a straight line. */
function between(a: number, b: number, from: Row, to: Row, t: number): number {
  if (!from.days || !to.days) return a + (b - a) * t;
  // `t` runs along the floor, which is the square root of time.
  const root = Math.sqrt(from.days) + (Math.sqrt(to.days) - Math.sqrt(from.days)) * t, days = root * root;
  const share = (days - from.days) / (to.days - from.days);
  return Math.sqrt((a * a * from.days * (1 - share) + b * b * to.days * share) / days);
}

function weave(rows: Row[], marks: number[], unscale: (x: number) => number) {
  const xs = [...new Set([...Array.from({ length: 81 }, (_, k) => k / 80), ...marks])].sort((a, b) => a - b);
  const at = rows.map((r) => xs.map((x) => r.f(unscale(x))));
  const ys: number[] = [], line: number[] = [], z: (number | null)[][] = [];
  rows.forEach((row, i) => {
    ys.push(row.at); line.push(i); z.push(at[i]);
    const next = rows[i + 1];
    if (!next) return;
    const cuts = Math.max(3, Math.round(56 * (next.at - row.at)));
    for (let k = 1; k < cuts; k++) {
      const t = k / cuts;
      ys.push(row.at + (next.at - row.at) * t); line.push(i + t);
      z.push(xs.map((_, j) => (at[i][j] == null || at[i + 1][j] == null ? null : between(at[i][j]!, at[i + 1][j]!, row, next, t))));
    }
  });
  return { xs, ys, line, z };
}

const dayText = (d: number) => String(d < 10 ? Math.round(d * 10) / 10 : Math.round(d));
const place = (v: number, low: number, high: number) => (high === low ? 0.5 : (v - low) / (high - low));

/** A quoted grid. With `iv`, rows are days to expiry; otherwise both axes are plain numbers and the sheet is a straight blend. */
export function solidFromGrid({ x, y, z }: Grid, names: { x: string; y: string; z: string; unit: string }, iv: boolean): Solid | null {
  if (x.length < 2 || y.length < 2) return null;
  const root = (d: number) => (iv && y[0] >= 0 ? Math.sqrt(d) : d), low = root(y[0]), high = root(y[y.length - 1]);
  const u = (v: number) => place(v, x[0], x[x.length - 1]);
  const rows = y.map((d, i): Row => ({ at: place(root(d), low, high), days: iv ? d : undefined, text: iv ? dayText(d) : String(d), f: curve(x, z[i], iv) }));
  const some = [...new Set([0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(t * (x.length - 1))))];
  return {
    ...weave(rows, x.map(u), (p) => { const near = x.find((v) => u(v) === p); return near ?? x[0] + p * (x[x.length - 1] - x[0]); }),
    dots: z.flatMap((row, i) => row.flatMap((v, j) => (v == null ? [] : [{ x: u(x[j]), y: rows[i].at, v, label: `${names.x} ${x[j]} · ${names.y} ${y[i]} · ${v.toFixed(2)}${names.unit}` }]))),
    xTicks: some.map((j) => ({ at: u(x[j]), text: String(x[j]) })), yTicks: rows.map((r) => ({ at: r.at, text: r.text })),
    xName: names.x, yName: iv ? "Days to expiry" : names.y, zName: names.z, unit: names.unit,
  };
}

/** Every out of the money quote, by strike as a percent of its own forward and by days to expiry. */
export function solidFromSlices(slices: AnalyzedSlice[]): Solid | null {
  const read = slices.map((s) => ({ days: s.T * 365, forward: s.forward, rows: s.rows.filter((r) => r.iv != null).sort((a, b) => a.strike - b.strike) }))
    .filter((s) => s.rows.length > 1 && s.days > 0).sort((a, b) => a.days - b.days);
  if (read.length < 2) return null;
  const all = read.flatMap((s) => s.rows.map((r) => (100 * r.strike) / s.forward)), low = Math.min(...all), high = Math.max(...all);
  const near = Math.sqrt(read[0].days), far = Math.sqrt(read[read.length - 1].days);
  const u = (m: number) => place(m, low, high);
  const rows = read.map((s): Row => {
    const x = s.rows.map((r) => u((100 * r.strike) / s.forward));
    return { at: place(Math.sqrt(s.days), near, far), days: s.days, text: dayText(s.days), f: curve(x, s.rows.map((r) => 100 * r.iv!)) };
  });
  const dots = read.flatMap((s, i) => s.rows.map((r): Dot => ({
    x: u((100 * r.strike) / s.forward), y: rows[i].at, v: 100 * r.iv!,
    label: `Strike ${r.strike.toLocaleString("en-IN")} (${((100 * r.strike) / s.forward).toFixed(1)}% of forward) · ${dayText(s.days)} days · ${(100 * r.iv!).toFixed(2)}%`,
  })));
  return {
    ...weave(rows, dots.map((d) => d.x), (p) => p), dots,
    xTicks: ticks(low, high, 5).map((m) => ({ at: u(m), text: `${Math.round(m * 10) / 10}%` })), yTicks: rows.map((r) => ({ at: r.at, text: r.text })),
    xName: "Strike, % of forward", yName: "Days to expiry", zName: "Implied volatility", unit: "%",
    forward: low < 100 && high > 100 ? u(100) : undefined,
  };
}
