/** Lines a person draws on a chart. Each point is a time and a price, so it stays put across timeframes. */
export type Tool = "cursor" | "trend" | "ray" | "level" | "box" | "fib";
export type Point = { at: number; price: number };
export type Drawing = { id: string; tool: Exclude<Tool, "cursor">; points: Point[] };

export const TOOLS: readonly (readonly [Tool, string])[] = [
  ["cursor", "Move and select"], ["trend", "Trend line"], ["ray", "Ray"], ["level", "Horizontal line"],
  ["box", "Rectangle"], ["fib", "Fibonacci retracement"],
];
export const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
export const pointsNeeded = (tool: Tool) => (tool === "level" ? 1 : 2);

const key = (instrument: string) => `tl-draw:${instrument}`;
const isPoint = (p: unknown): p is Point => !!p && Number.isFinite((p as Point).at) && Number.isFinite((p as Point).price);
const isDrawing = (d: unknown): d is Drawing => {
  const x = d as Drawing;
  return !!x && typeof x.id === "string" && TOOLS.some(([t]) => t === x.tool) && (x.tool as Tool) !== "cursor"
    && Array.isArray(x.points) && x.points.length === pointsNeeded(x.tool) && x.points.every(isPoint);
};

export function loadDrawings(instrument: string): Drawing[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(instrument)) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isDrawing) : [];
  } catch { return []; }
}

export function saveDrawings(instrument: string, drawings: Drawing[]) {
  try {
    if (drawings.length) localStorage.setItem(key(instrument), JSON.stringify(drawings));
    else localStorage.removeItem(key(instrument));
  } catch { /* storage is blocked: the lines last until the page is closed */ }
}

/**
 * Where a time sits on the chart's axis, counted in bars. The axis skips the hours the market is shut, so a time
 * is placed between its neighbouring bars. Outside the bars it is counted on in steps of the timeframe.
 */
export function logicalOf(times: number[], at: number, step: number): number {
  const last = times.length - 1;
  if (last < 0) return 0;
  if (at <= times[0]) return (at - times[0]) / step;
  if (at >= times[last]) return last + (at - times[last]) / step;
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= at) lo = mid; else hi = mid;
  }
  return lo + (at - times[lo]) / (times[hi] - times[lo]);
}

export function atOf(times: number[], logical: number, step: number): number {
  const last = times.length - 1;
  if (last < 0) return 0;
  if (logical <= 0) return times[0] + logical * step;
  if (logical >= last) return times[last] + (logical - last) * step;
  const i = Math.floor(logical);
  return times[i] + (logical - i) * (times[i + 1] - times[i]);
}

export type XY = { x: number; y: number };

function toSegment(p: XY, a: XY, b: XY, ray: boolean) {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  let t = length ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / length : 0;
  t = Math.max(0, ray ? t : Math.min(1, t));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** How many pixels `p` is from a drawing whose points are at `at` on screen. */
export function distance(tool: Drawing["tool"], at: XY[], p: XY): number {
  const [a, b] = at;
  if (tool === "level") return Math.abs(p.y - a.y);
  if (tool === "trend" || tool === "ray") return toSegment(p, a, b, tool === "ray");
  const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  if (tool === "box") return Math.min(...corners.map((c, i) => toSegment(p, c, corners[(i + 1) % 4], false)));
  return Math.min(...FIB.map((f) => {
    const y = b.y + (a.y - b.y) * f;
    return toSegment(p, { x: a.x, y }, { x: b.x, y }, false);
  }));
}
