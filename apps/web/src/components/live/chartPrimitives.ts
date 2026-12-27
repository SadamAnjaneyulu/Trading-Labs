import type {
  IChartApi, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { channelOffset, FIB, logicalOf, rewardToRisk, type Drawing, type Point, type XY } from "@/lib/live/drawings";
import type { Profile } from "@/lib/live/indicators";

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

abstract class Layer implements ISeriesPrimitive<Time> {
  protected held: SeriesAttachedParameter<Time> | null = null;
  attached(p: SeriesAttachedParameter<Time>) { this.held = p; }
  detached() { this.held = null; }
  protected redraw() { this.held?.requestUpdate(); }
  protected abstract zOrder: "top" | "bottom";
  protected abstract paint(c: CanvasRenderingContext2D, width: number, height: number): void;
  paneViews() {
    return [{
      zOrder: () => this.zOrder,
      renderer: () => ({
        draw: (target: Target) =>
          target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width, mediaSize.height)),
      }),
    }];
  }
}

export type ProfileState = { profile: Profile; inArea: string; outside: string; busiest: string } | null;

/** Volume at each price, drawn as bars in from the right hand side. */
export class VolumeProfile extends Layer {
  protected zOrder = "bottom" as const;
  private state: ProfileState = null;
  set(next: ProfileState) {
    this.state = next;
    this.redraw();
  }
  protected paint(c: CanvasRenderingContext2D, width: number) {
    const s = this.state, series = this.held?.series as Series | undefined;
    if (!s || !series) return;
    const { low, step, volumes, vah, val, poc } = s.profile, most = Math.max(...volumes);
    c.save();
    volumes.forEach((v, i) => {
      const top = series.priceToCoordinate(low + (i + 1) * step), bottom = series.priceToCoordinate(low + i * step);
      if (top == null || bottom == null || !most) return;
      const mid = low + (i + 0.5) * step, long = (v / most) * width * 0.2;
      c.fillStyle = Math.abs(mid - poc) < step / 2 ? s.busiest : mid > val && mid < vah ? s.inArea : s.outside;
      c.globalAlpha = Math.abs(mid - poc) < step / 2 ? 0.55 : 0.28;
      c.fillRect(width - long, top + 0.5, long, Math.max(1, bottom - top - 1));
    });
    c.restore();
  }
}

/** A range fixed for one stretch of time: a shaded box, and a dashed outline for the wider one. */
export type Box = { from: number; to: number; low: number; high: number; outerLow: number; outerHigh: number };
export type BoxState = { boxes: Box[]; times: number[]; step: number; colour: string };

/** Boxes over the price pane. A box runs from the left edge of its first bar to the left edge of the bar after it. */
export class Boxes extends Layer {
  protected zOrder = "bottom" as const;
  private state: BoxState = { boxes: [], times: [], step: 60_000, colour: "#888888" };
  set(next: BoxState) {
    this.state = next;
    this.redraw();
  }
  protected paint(c: CanvasRenderingContext2D) {
    const held = this.held, x = held && scaleX(held.chart as IChartApi);
    if (!held || !x) return;
    const series = held.series as Series, { boxes, times, step, colour } = this.state;
    const edge = (at: number) => x.zero + x.step * (logicalOf(times, at, step) - 0.5);
    c.save();
    c.strokeStyle = c.fillStyle = colour;
    c.lineWidth = 1;
    for (const b of boxes) {
      const [top, bottom, above, below] = [b.high, b.low, b.outerHigh, b.outerLow].map((p) => series.priceToCoordinate(p));
      if (top == null || bottom == null || above == null || below == null) continue;
      const left = edge(b.from) + 1, width = Math.max(1, edge(b.to) - edge(b.from) - 2);
      c.globalAlpha = 0.1;
      c.fillRect(left, top, width, bottom - top);
      c.globalAlpha = 0.8;
      c.setLineDash([]);
      c.strokeRect(left, top, width, bottom - top);
      c.globalAlpha = 0.6;
      c.setLineDash([4, 3]);
      c.strokeRect(left, above, width, below - above);
    }
    c.restore();
  }
}

export type Screen = {
  drawings: Drawing[]; selected: string | null; times: number[]; step: number; ink: string; gain: string; loss: string;
};

const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Draws the person's lines on the price pane. It is redrawn by the chart, so it follows panning and zooming. */
export class Drawings extends Layer {
  protected zOrder = "top" as const;
  private state: Screen = { drawings: [], selected: null, times: [], step: 60_000, ink: "#888888", gain: "#2ea36b", loss: "#e5484d" };
  set(next: Screen) {
    this.state = next;
    this.redraw();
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
  protected paint(c: CanvasRenderingContext2D, width: number, height: number) {
    for (const d of this.state.drawings) {
      const at = this.place(d.points);
      if (!at) continue;
      const on = d.id === this.state.selected;
      c.save();
      c.strokeStyle = c.fillStyle = d.color ?? this.state.ink;
      c.lineWidth = on ? 2.4 : 1.6;
      c.font = "12px sans-serif";
      this.shape(c, d, at, width, height);
      if (on) {
        // A freehand stroke has many points; marking its two ends is enough to show it is chosen.
        for (const p of d.tool === "brush" ? [at[0], at[at.length - 1]] : at) {
          c.beginPath(); c.arc(p.x, p.y, 4.5, 0, 2 * Math.PI);
          c.fillStyle = "#ffffff"; c.fill(); c.lineWidth = 1.6; c.stroke();
        }
      }
      c.restore();
    }
  }
  private shape(c: CanvasRenderingContext2D, d: Drawing, at: XY[], width: number, height: number) {
    const [a, b] = at;
    const line = (p: XY, q: XY) => { c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y); c.stroke(); };
    const fill = (p: XY, q: XY, colour: string, alpha: number) => {
      c.save(); c.fillStyle = colour; c.globalAlpha = alpha;
      c.fillRect(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.abs(q.x - p.x), Math.abs(q.y - p.y));
      c.restore();
    };
    const far = (from: XY, to: XY) => {
      const dx = to.x - from.x, dy = to.y - from.y, k = dx || dy ? (2 * (width + height)) / Math.hypot(dx, dy) : 0;
      return { x: from.x + dx * k, y: from.y + dy * k };
    };
    if (d.tool === "level") {
      line({ x: 0, y: a.y }, { x: width, y: a.y });
      c.fillText(money(d.points[0].price), 6, a.y - 4);
    } else if (d.tool === "vline") line({ x: a.x, y: 0 }, { x: a.x, y: height });
    else if (d.tool === "text") {
      c.font = "600 13px sans-serif";
      c.fillText(d.text ?? "", a.x, a.y);
    } else if (d.tool === "trend") line(a, b);
    else if (d.tool === "brush") {
      c.lineJoin = c.lineCap = "round";
      c.beginPath(); c.moveTo(a.x, a.y);
      for (const p of at.slice(1)) c.lineTo(p.x, p.y);
      c.stroke();
    }
    else if (d.tool === "arrow") {
      line(a, b);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      for (const turn of [-2.6, 2.6]) line(b, { x: b.x + 11 * Math.cos(angle + turn), y: b.y + 11 * Math.sin(angle + turn) });
    } else if (d.tool === "ray") line(a, far(a, b));
    else if (d.tool === "extended") line(far(b, a), far(a, b));
    else if (d.tool === "channel") {
      const down = channelOffset(at), a2 = { x: a.x, y: a.y + down }, b2 = { x: b.x, y: b.y + down };
      line(a, b); line(a2, b2);
      c.globalAlpha = 0.08; c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.lineTo(b2.x, b2.y); c.lineTo(a2.x, a2.y); c.fill();
    } else if (d.tool === "box") {
      fill(a, b, c.strokeStyle as string, 0.08);
      c.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    } else if (d.tool === "ruler") {
      const [p, q] = d.points, moved = q.price - p.price, colour = moved < 0 ? this.state.loss : this.state.gain;
      fill(a, b, colour, 0.12);
      c.strokeStyle = c.fillStyle = colour;
      line(a, { x: a.x, y: b.y }); line({ x: a.x, y: b.y }, b);
      const bars = Math.round(logicalOf(this.state.times, q.at, this.state.step) - logicalOf(this.state.times, p.at, this.state.step));
      c.font = "600 12px sans-serif";
      c.fillText(`${moved >= 0 ? "+" : ""}${money(moved)} (${((moved / p.price) * 100).toFixed(2)}%) · ${bars} bars`, Math.min(a.x, b.x) + 6, Math.min(a.y, b.y) - 5);
    } else if (d.tool === "long" || d.tool === "short") {
      const [entry, stop, target] = at, [e, s, t] = d.points, right = { x: stop.x, y: entry.y };
      fill(entry, stop, this.state.loss, 0.18);
      fill(entry, target, this.state.gain, 0.18);
      line(entry, right);
      const ratio = rewardToRisk(d), x = Math.min(entry.x, stop.x) + 5;
      c.fillStyle = this.state.ink;
      c.fillText(`Entry ${money(e.price)}${ratio == null ? "" : ` · reward ${ratio.toFixed(2)} times the risk`}`, x, entry.y - 4);
      c.fillText(`Stop ${money(s.price)} (${money(Math.abs(e.price - s.price))} points)`, x, stop.y + (stop.y > entry.y ? 14 : -4));
      c.fillText(`Target ${money(t.price)} (${money(Math.abs(t.price - e.price))} points)`, x, target.y + (target.y > entry.y ? 14 : -4));
    } else {
      for (const f of FIB) {
        const y = b.y + (a.y - b.y) * f, price = d.points[1].price + (d.points[0].price - d.points[1].price) * f;
        line({ x: Math.min(a.x, b.x), y }, { x: Math.max(a.x, b.x), y });
        c.fillText(`${(100 * f).toFixed(1)}%  ${price.toFixed(2)}`, Math.min(a.x, b.x) + 4, y - 3);
      }
    }
  }
}
