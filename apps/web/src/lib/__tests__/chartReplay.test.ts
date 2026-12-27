// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { loadAlerts, newAlert, reached, saveAlerts } from "../live/alerts";
import { assemble, closedBy } from "../live/assemble";
import { summarize } from "../live/chainSummary";
import { BRUSH_POINTS, distance, finish, isDrawing } from "../live/drawings";
import { layoutData } from "../live/layouts";

const bar = (at: number, high: number, low: number) => ({ at, open: low, high, low, close: high });
const open = Date.parse("2026-12-21T03:45:00Z");                                   // 09:15 in India

afterEach(() => localStorage.clear());

describe("price alerts", () => {
  it("wait for the price to come from where it was when they were set", () => {
    const above = newAlert(110, 100, 1000), below = newAlert(90, 100, 1000);
    expect([above.above, below.above]).toEqual([true, false]);
    const list = [above, below];
    expect(reached(list, [], 105, 2000)).toBe(list);
    expect(reached(list, [], 111, 2000).map((a) => a.hit)).toEqual([2000, undefined]);
    expect(reached(list, [], 89, 3000).map((a) => a.hit)).toEqual([undefined, 3000]);
  });
  it("see a touch inside a later bar, and ignore the bars from before they were set", () => {
    const set = [newAlert(110, 100, 1000)];
    expect(reached(set, [bar(500, 120, 99)], 100, 2000)).toBe(set);
    expect(reached(set, [bar(1500, 110, 99)], 100, 2000)[0].hit).toBe(2000);
  });
  it("are kept per instrument", () => {
    saveAlerts("a", [newAlert(5, 4, 1)]);
    expect(loadAlerts("a")).toHaveLength(1);
    expect(loadAlerts("b")).toEqual([]);
    localStorage.setItem("tl-alerts:a", "[{\"price\":-1}]");
    expect(loadAlerts("a")).toEqual([]);
  });
});

describe("replay and bars", () => {
  const minutes = Array.from({ length: 30 }, (_, i) => bar(open + i * 60_000, 101 + i, 100 + i));
  it("keeps only the longer bars that had closed by the replayed moment", () => {
    const made = assemble({ venue: "india", tf: 15, today: minutes, history: [], now: 0 });
    expect(made.drawn).toHaveLength(2);
    expect(closedBy(made.drawn, open + 20 * 60_000, 15, "india")).toHaveLength(1);
    expect(closedBy(made.drawn, open + 30 * 60_000, 15, "india")).toHaveLength(2);
  });
  it("adds the streamed price only while it is fresh and the market is open", () => {
    const at = open + 30 * 60_000;
    expect(assemble({ venue: "india", tf: 1, today: minutes, history: [], streamed: { price: 500, at }, now: at + 1000 }).drawn.at(-1)!.close).toBe(500);
    expect(assemble({ venue: "india", tf: 1, today: minutes, history: [], streamed: { price: 500, at }, now: at + 120_000 }).ticking).toBe(false);
  });
});

describe("option totals", () => {
  it("counts open contracts and prices the move from the strike where call and put cost alike", () => {
    const q = (strike: number, right: "C" | "P", bid: number, oi: number) => ({ strike, right, bid, ask: bid + 2, oi });
    const found = summarize({ expiry: "2026-12-29T15:30:00+05:30", quotes: [q(100, "C", 9, 5), q(100, "P", 2, 30), q(105, "C", 5, 20), q(105, "P", 4, 10), q(110, "C", 1, 40)] });
    expect([found.calls, found.puts]).toEqual([65, 40]);
    expect(found.atm).toEqual({ strike: 105, straddle: 11 });
    expect(found.callStrikes.map((s) => s.strike)).toEqual([110, 105, 100]);
    expect(found.putStrikes.map((s) => s.strike)).toEqual([100, 105]);
  });
});

describe("freehand drawing and saved layouts", () => {
  const stroke = Array.from({ length: 500 }, (_, i) => ({ at: open + i * 1000 + 0.4, price: 100 + Math.sin(i / 20) }));
  it("thins a long stroke and keeps both ends", () => {
    const points = finish("brush", stroke);
    expect(points).toHaveLength(BRUSH_POINTS);
    expect([points[0].at, points.at(-1)!.at]).toEqual([open, open + 499_000]);
    expect(isDrawing({ id: "a", tool: "brush", points })).toBe(true);
    expect(isDrawing({ id: "a", tool: "brush", points: points.slice(0, 1) })).toBe(false);
    expect(distance("brush", [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], { x: 12, y: 5 })).toBe(2);
  });
  it("opens layouts saved before the new settings, and keeps the new ones", () => {
    const old = { tf: 5, style: "candles", indicators: {}, overlays: {}, instrument: "x", drawings: [] };
    expect(layoutData.safeParse(old).success).toBe(true);
    expect(layoutData.safeParse({ ...old, style: "heikin", scale: "log", split: 4, tfs: [15, 60, 1440] }).success).toBe(true);
    expect(layoutData.safeParse({ ...old, split: 3 }).success).toBe(false);
  });
});
