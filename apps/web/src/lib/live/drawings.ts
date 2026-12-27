/** Lines a person draws on a chart. Each point is a time and a price, so it stays put across timeframes. */
export type Shape = "trend" | "ray" | "extended" | "arrow" | "level" | "vline" | "channel" | "fib" | "box" | "text" | "brush" | "ruler" | "long" | "short";
export type Tool = "cursor" | Shape;
export type Point = { at: number; price: number };
export type Drawing = { id: string; tool: Shape; points: Point[]; color?: string; text?: string };

export const TOOL_NAMES: Record<Tool, string> = {
  cursor: "Move and select", trend: "Trend line", ray: "Ray", extended: "Extended line", arrow: "Arrow", level: "Horizontal line",
  vline: "Vertical line", channel: "Parallel channel", fib: "Fibonacci retracement", box: "Rectangle", text: "Text note", brush: "Freehand",
  ruler: "Measure", long: "Long position (entry, stop, target)", short: "Short position (entry, stop, target)",
};
/** The buttons at the side of the chart. A group shows the tool last picked from it and opens to show the rest. */
export const GROUPS: readonly { name: string; tools: readonly Tool[] }[] = [
  { name: "Pointer", tools: ["cursor"] },
  { name: "Lines", tools: ["trend", "ray", "extended", "arrow", "level", "vline"] },
  { name: "Channels and Fibonacci", tools: ["fib", "channel"] },
  { name: "Shapes and notes", tools: ["box", "text", "brush"] },
  { name: "Positions and measure", tools: ["long", "short", "ruler"] },
];
export const COLOURS = ["#ffa028", "#f2695a", "#34c493", "#e8c547", "#a9aaae"] as const;
export const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

/** Clicks needed to place a shape. A position takes two: the entry and the stop. */
export const clicksNeeded = (tool: Shape) => (tool === "level" || tool === "vline" || tool === "text" ? 1 : tool === "channel" ? 3 : 2);
/** Points a finished shape holds. A position also keeps its target, first set at twice the risk. */
export const pointsKept = (tool: Shape) => (tool === "long" || tool === "short" ? 3 : clicksNeeded(tool));

/** The most points a freehand stroke keeps, so a layout with many of them stays small. */
export const BRUSH_POINTS = 80;

/** A stroke thinned evenly to `BRUSH_POINTS`, keeping both ends, with the prices rounded to what can be seen. */
export function thin(points: Point[], most = BRUSH_POINTS): Point[] {
  const kept = points.length <= most ? points : Array.from({ length: most }, (_, i) => points[Math.round((i * (points.length - 1)) / (most - 1))]);
  return kept.map((p) => ({ at: Math.round(p.at), price: Number(p.price.toPrecision(8)) }));
}

/** The finished points of a shape from the clicks made. */
export function finish(tool: Shape, clicks: Point[]): Point[] {
  if (tool === "brush") return thin(clicks);
  if (tool !== "long" && tool !== "short") return clicks;
  const [entry, other] = clicks;
  const risk = Math.abs(entry.price - other.price), side = tool === "long" ? 1 : -1;
  return [entry, { at: other.at, price: entry.price - side * risk }, { at: other.at, price: entry.price + side * 2 * risk }];
}

/** Reward over risk of a position drawing, or null when the stop sits on the entry. */
export function rewardToRisk(d: Drawing): number | null {
  const [entry, stop, target] = d.points;
  const risk = Math.abs(entry.price - stop.price);
  return risk ? Math.abs(target.price - entry.price) / risk : null;
}

/** One handle dragged to `to`. A position keeps its stop and target together in time. */
export function dragPoint(d: Drawing, index: number, to: Point): Drawing {
  const points = d.points.map((p, i) => (i === index ? to : p));
  if ((d.tool === "long" || d.tool === "short") && index > 0) {
    for (const i of [1, 2]) points[i] = { at: to.at, price: points[i].price };
  }
  return { ...d, points };
}

const key = (instrument: string) => `tl-draw:${instrument}`;
const isPoint = (p: unknown): p is Point => !!p && Number.isFinite((p as Point).at) && Number.isFinite((p as Point).price);
export const isDrawing = (d: unknown): d is Drawing => {
  const x = d as Drawing;
  return !!x && typeof x.id === "string" && x.tool !== ("cursor" as Shape) && Object.hasOwn(TOOL_NAMES, x.tool)
    && Array.isArray(x.points) && (x.tool === "brush" ? x.points.length >= 2 && x.points.length <= BRUSH_POINTS : x.points.length === pointsKept(x.tool))
    && x.points.every(isPoint);
};

export function loadDrawings(instrument: string): Drawing[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(instrument)) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isDrawing) : [];
  } catch { return []; }
}

/** Said when an instrument's drawings change, so other charts of it can read them again. */
export const DRAWN = "tl-drawings";

export function saveDrawings(instrument: string, drawings: Drawing[]) {
  try {
    if (drawings.length) localStorage.setItem(key(instrument), JSON.stringify(drawings));
    else localStorage.removeItem(key(instrument));
  } catch { /* storage is blocked: the lines last until the page is closed */ }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(DRAWN, { detail: instrument }));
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

/** The bar's open, high, low or close nearest to `price`, for the magnet. */
export function snap(bar: { open: number; high: number; low: number; close: number }, price: number): number {
  return [bar.open, bar.high, bar.low, bar.close].reduce((best, v) => (Math.abs(v - price) < Math.abs(best - price) ? v : best));
}

export type XY = { x: number; y: number };

function toSegment(p: XY, a: XY, b: XY, from = 0, to = 1) {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  let t = length ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / length : 0;
  t = Math.max(from, Math.min(to, t));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** How far down the second line of a channel sits from the first, on screen: it passes through the third point. */
export function channelOffset([a, b, c]: XY[]): number {
  return c.y - (b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x));
}

const inside = (p: XY, a: XY, b: XY) =>
  p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);

/** How many pixels `p` is from a drawing whose points are at `at` on screen. */
export function distance(tool: Shape, at: XY[], p: XY): number {
  const [a, b] = at;
  if (tool === "brush") return Math.min(...at.slice(1).map((q, i) => toSegment(p, at[i], q)));
  if (tool === "level") return Math.abs(p.y - a.y);
  if (tool === "vline") return Math.abs(p.x - a.x);
  if (tool === "text") return inside(p, { x: a.x - 4, y: a.y - 14 }, { x: a.x + 80, y: a.y + 6 }) ? 0 : Math.hypot(p.x - a.x, p.y - a.y);
  if (tool === "trend" || tool === "arrow") return toSegment(p, a, b);
  if (tool === "ray") return toSegment(p, a, b, 0, Infinity);
  if (tool === "extended") return toSegment(p, a, b, -Infinity, Infinity);
  if (tool === "channel") {
    const d = channelOffset(at);
    return Math.min(toSegment(p, a, b), toSegment(p, { x: a.x, y: a.y + d }, { x: b.x, y: b.y + d }));
  }
  if (tool === "long" || tool === "short") {
    const [entry, stop, target] = at;
    return inside(p, { x: entry.x, y: stop.y }, { x: stop.x, y: target.y }) ? 0 : toSegment(p, entry, { x: stop.x, y: entry.y });
  }
  const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  if (tool === "box" || tool === "ruler") return Math.min(...corners.map((c, i) => toSegment(p, c, corners[(i + 1) % 4])));
  return Math.min(...FIB.map((f) => {
    const y = b.y + (a.y - b.y) * f;
    return toSegment(p, { x: a.x, y }, { x: b.x, y });
  }));
}

