import type {
  IChartApi, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { FIB, logicalOf, type Drawing, type Point, type XY } from "@/lib/live/drawings";

type Series = ISeriesApi<"Candlestick"> | ISeriesApi<"Line">;
/** The part of the library's canvas target used here. */
type Target = { useMediaCoordinateSpace: (paint: (scope: { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } }) => void) => void };

/** Screen position of a logical bar number. The library answers only for whole bars, so the rest is measured from two. */
export function scaleX(chart: IChartApi) {
  const scale = chart.timeScale();
  const zero = scale.logicalToCoordinate(0 as Logical), one = scale.logicalToCoordinate(1 as Logical);
  return zero == null || one == null || one === zero ? null : { zero, step: one - zero };
}

/** The time left in the bar that is forming, written on the price scale just under the last price. */
export class Countdown implements ISeriesPrimitive<Time> {
  private held: SeriesAttachedParameter<Time> | null = null;
  private now: { price: number; text: string; back: string; ink: string } | null = null;
  attached(p: SeriesAttachedParameter<Time>) { this.held = p; }
  detached() { this.held = null; }
  set(next: Countdown["now"]) {
    this.now = next;
    this.held?.requestUpdate();
  }
  priceAxisViews() {
    const now = this.now, y = now && this.held?.series.priceToCoordinate(now.price);
    if (!now || y == null) return [];
    return [{ coordinate: () => y + 19, text: () => now.text, textColor: () => now.ink, backColor: () => now.back }];
  }
}

export type Screen = { drawings: Drawing[]; selected: string | null; times: number[]; step: number; ink: string; chosen: string };

/** Draws the person's lines on the price pane. It is redrawn by the chart, so it follows panning and zooming. */
export class Drawings implements ISeriesPrimitive<Time> {
  private held: SeriesAttachedParameter<Time> | null = null;
  private state: Screen = { drawings: [], selected: null, times: [], step: 60_000, ink: "#888888", chosen: "#888888" };
  attached(p: SeriesAttachedParameter<Time>) { this.held = p; }
  detached() { this.held = null; }
  set(next: Screen) {
    this.state = next;
    this.held?.requestUpdate();
  }
  /** Where the points of a drawing are on screen, or null before the chart is laid out. */
  place(points: Point[]): XY[] | null {
    const held = this.held, x = held && scaleX(held.chart as IChartApi);
    if (!held || !x) return null;
    const out: XY[] = [];
    for (const p of points) {
      const y = (held.series as Series).priceToCoordinate(p.price);
      if (y == null) return null;
      out.push({ x: x.zero + x.step * logicalOf(this.state.times, p.at, this.state.step), y });
    }
    return out;
  }
  paneViews() {
    return [{
      zOrder: () => "top" as const,
      renderer: () => ({
        draw: (target: Target) =>
          target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width)),
      }),
    }];
  }
  private paint(c: CanvasRenderingContext2D, width: number) {
    for (const d of this.state.drawings) {
      const at = this.place(d.points);
      if (!at) continue;
      const on = d.id === this.state.selected, [a, b] = at;
      c.save();
      c.strokeStyle = c.fillStyle = on ? this.state.chosen : this.state.ink;
      c.lineWidth = on ? 2 : 1.4;
      c.font = "12px sans-serif";
      const line = (p: XY, q: XY) => { c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y); c.stroke(); };
      if (d.tool === "level") line({ x: 0, y: a.y }, { x: width, y: a.y });
      else if (d.tool === "trend") line(a, b);
      else if (d.tool === "ray") {
        const dx = b.x - a.x, dy = b.y - a.y, far = dx || dy ? (2 * width) / Math.hypot(dx, dy) : 0;
        line(a, { x: a.x + dx * far, y: a.y + dy * far });
      } else if (d.tool === "box") {
        c.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        c.globalAlpha = 0.08;
        c.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      } else {
        for (const f of FIB) {
          const y = b.y + (a.y - b.y) * f, price = d.points[1].price + (d.points[0].price - d.points[1].price) * f;
          line({ x: Math.min(a.x, b.x), y }, { x: Math.max(a.x, b.x), y });
          c.fillText(`${(100 * f).toFixed(1)}%  ${price.toFixed(2)}`, Math.min(a.x, b.x) + 4, y - 3);
        }
      }
      if (on) for (const p of at) { c.beginPath(); c.arc(p.x, p.y, 4, 0, 2 * Math.PI); c.fill(); }
      c.restore();
    }
  }
}
