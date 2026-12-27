// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { group, joinBars, joinSessions, barStart, withPrice } from "@/lib/live/candles";
import { PriceChart } from "../live/PriceChart";
import { NextSession } from "../live/NextSession";

const start = Date.parse("2026-12-21T03:45:00Z");
const bars = Array.from({ length: 12 }, (_, i) => ({ at: start + i * 60_000, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i }));

// The chart library draws on a canvas, which jsdom lacks, so what is handed to it is checked instead.
const chart = vi.hoisted(() => {
  const series = { setData: vi.fn(), applyOptions: vi.fn(), createPriceLine: vi.fn(() => ({})), removePriceLine: vi.fn(), attachPrimitive: vi.fn() };
  const scale = { applyOptions: vi.fn(), setVisibleLogicalRange: vi.fn() };
  Object.assign(series, { priceScale: () => scale });
  return { series, scale, addSeries: vi.fn(() => series) };
});
vi.mock("lightweight-charts", () => ({
  CandlestickSeries: "Candlestick", LineSeries: "Line", HistogramSeries: "Histogram", AreaSeries: "Area", BarSeries: "Bar", PriceScaleMode: { Normal: 0, Logarithmic: 1, Percentage: 2 }, CrosshairMode: { Normal: 0 }, LineStyle: { Solid: 0, Dashed: 2 },
  createChart: () => ({ addSeries: chart.addSeries, timeScale: () => chart.scale, priceScale: () => chart.scale, subscribeCrosshairMove: vi.fn(), subscribeClick: vi.fn(), remove: vi.fn() }),
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("bars for drawing", () => {
  it("joins one minute bars into bars of the chosen timeframe", () => {
    const out = joinBars(bars, 5);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ at: start, slot: 0, open: 100, high: 106, low: 99, close: 105 });
    expect(out[2]).toMatchObject({ slot: 2, open: 110, close: 112 });
  });
  it("leaves no night between sessions and never joins two of them", () => {
    const next = bars.map((b) => ({ ...b, at: b.at + 86_400_000 }));
    const out = joinSessions([...bars, ...next], 60, (at) => new Date(at).toISOString().slice(0, 10));
    expect(out.map((c) => c.slot)).toEqual([0, 1]);
  });
  it("counts bars from the session open, the day or the Monday", () => {
    const monday = Date.parse("2026-12-21T03:45:00Z");                       // 09:15 in India
    expect(barStart(monday + 61 * 60_000, 60, "india")).toBe(monday + 60 * 60_000);
    expect(barStart(monday + 3 * 86_400_000, 10080, "india")).toBe(Date.parse("2026-12-20T18:30:00Z"));
    expect(barStart(monday, 1440, "crypto")).toBe(Date.parse("2026-12-21T00:00:00Z"));
    expect(barStart(Date.parse("2026-07-01T14:00:00Z"), 60, "us")).toBe(Date.parse("2026-07-01T13:30:00Z"));
    expect(group(bars, 5, "india").map((b) => [b.open, b.high, b.low, b.close])).toEqual(joinBars(bars, 5).map((b) => [b.open, b.high, b.low, b.close]));
  });
  it("adds the newest price to its bar or opens the next one", () => {
    const five = group(bars, 5, "india");
    expect(withPrice(five, 200, bars[11].at, 5, "india").at(-1)).toMatchObject({ high: 200, close: 200, low: five[2].low });
    expect(withPrice(five, 90, start + 16 * 60_000, 5, "india")).toHaveLength(4);
    expect(withPrice(five, 90, start, 5, "india")).toBe(five);
  });
  it("draws candles or a line with a priced line at every level", () => {
    const props = { bars, tf: 1, venue: "india" as const, label: "Price", fit: "a", levels: [{ price: 105, label: "1 in 10 above" }] };
    const { rerender } = render(<PriceChart {...props} style="candles" />);
    expect(chart.addSeries).toHaveBeenCalledWith("Candlestick", expect.anything());
    expect(chart.series.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ price: 105, title: "1 in 10 above", axisLabelVisible: true }));
    rerender(<PriceChart {...props} style="line" />);
    expect(chart.addSeries).toHaveBeenCalledWith("Line", expect.objectContaining({ lineWidth: 2 }));
    expect(chart.series.setData).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ value: 101 })]));
    expect(screen.getByText("1 in 10 above")).toBeTruthy();
  });
});

const count = { k: 30, n: 60, p: 0.5, low: 0.38, high: 0.62 };
const span = { n: 100, first: "2025-01-01", last: "2026-12-21", largest: { width: 0.05, from: "2025-06-04" },
  rows: [{ q: 0.5, label: "Half the time" }, { q: 0.8, label: "4 in 5" }, { q: 0.95, label: "19 in 20" }].map((r) => ({ ...r, width: 0.02, high: 110, low: 108, up: 0.01, down: 0.01, checked: { inside: 79, of: 100 } })) };
const reach = [["above", 0.1, 112], ["above", 0.25, 111], ["above", 0.5, 110], ["below", 0.5, 108], ["below", 0.25, 107], ["below", 0.1, 106]]
  .map(([side, chance, price]) => ({ side, chance, price, move: 0.01, multiple: 1, reached: 40, of: 300, low: 0.1, high: 0.18, held: side === "above" }));
const outlook = {
  first: "2025-01-01", last: "2026-12-21", sessions: 480, left_out: 2, days: 5, close: 109, by_volume: false, bar_minutes: 5, locked_from: null,
  bars, barrier_share: 0.25, kinds_tested: 3,
  forecast: { model: "HAR", move: 0.008, annual: 0.127, usual: 0.008, rank: 0.55, rank_of: 252, scored: 400, error: 0.41, against: [{ name: "Exponential average", error: 0.45, p: 0.2, beaten: false }] },
  reach: { days: 400, rows: reach },
  implied: null,
  window: { sessions: 5, name: "1 week", from: "2026-12-15", to: "2026-12-21", high: 112, low: 100, change: 0.01, change_rank: 0.6, width: 0.03, width_rank: 0.4, vol: 0.12, vol_rank: 0.3, runs: 475, close_at: 0.75, straightness: 0.4 },
  momentum: [{ name: "First half hour, from the last close", k: 201, n: 400, p: 0.5025, low: 0.45, high: 0.55, gain_bps: 0.3, luck: 0.48, better: false }],
  gaps: [{ name: "Small gap", from: 0, to: 0.25, n: 100, carried: 55, filled: 80 }],
  levels: [{ key: "poc", name: "Most traded price", price: 109.5, away: 0.005, days: 400, touches: 200, held: 90, resolved: 180, rate: 0.5, low: 0.43, high: 0.57, random: 0.49, p: 0.4, verdict: "chance" }],
  ranges: { day: span, week: span, vol_next: 0.01, vol_usual: 0.01 },
  probabilities: { day: [{ name: "Goes above the last session's high", all: count, like: { ...count, k: 0, n: 0, p: null } }], week: [{ name: "Goes above the last 5 sessions' high", all: count }], close_at: "top" },
};

describe("the next day view", () => {
  it("shows the forecast, the odds of each level with their check, and asks for the chosen lookback", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(outlook)));
    vi.stubGlobal("fetch", fetch);
    render(<NextSession market="nse" symbol="NIFTY" name="Nifty 50" india />);
    expect(await screen.findByText(/Expect a move of about 0\.80%/)).toBeTruthy();
    expect(screen.getAllByText("Matched its odds")).toHaveLength(3);
    expect(screen.getAllByText("Did not match its odds")).toHaveLength(3);
    expect(screen.getByText("Could easily be a coin")).toBeTruthy();
    expect(screen.getByText("No better than a random line")).toBeTruthy();
    expect(screen.getByText(/India VIX is not in the stored data yet/)).toBeTruthy();
    expect(screen.getByText("No such day")).toBeTruthy();
    expect(String(fetch.mock.calls[0][0])).toContain("days=5");
    fireEvent.click(screen.getByRole("button", { name: "3 months" }));
    await screen.findByText(/Expect a move of about/);
    expect(String(fetch.mock.calls.at(-1)![0])).toContain("days=63");
  });
});
