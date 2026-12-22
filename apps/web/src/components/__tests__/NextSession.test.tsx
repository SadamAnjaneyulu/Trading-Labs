// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { joinBars, joinSessions } from "@/lib/live/candles";
import { PriceChart } from "../live/PriceChart";
import { NextSession } from "../live/NextSession";

const start = Date.parse("2026-12-21T03:45:00Z");
const bars = Array.from({ length: 12 }, (_, i) => ({ at: start + i * 60_000, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i }));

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
  it("draws candles or a line", () => {
    const props = { bars: joinBars(bars, 5), slots: 10, label: "Price", axis: () => "", time: () => "" };
    const { container, rerender } = render(<PriceChart {...props} style="candles" />);
    expect(container.querySelectorAll('[data-style="candle"]')).toHaveLength(3);
    rerender(<PriceChart {...props} style="line" />);
    expect(container.querySelectorAll('[data-style="candle"]')).toHaveLength(0);
    expect(container.querySelector('[data-style="line"]')).not.toBeNull();
  });
});

const count = { k: 30, n: 60, p: 0.5, low: 0.38, high: 0.62 };
const span = { n: 100, first: "2025-01-01", last: "2026-12-21", largest: { width: 0.05, from: "2025-06-04" },
  rows: [{ q: 0.5, label: "Half the time" }, { q: 0.8, label: "4 in 5" }, { q: 0.95, label: "19 in 20" }].map((r) => ({ ...r, width: 0.02, high: 110, low: 108, up: 0.01, down: 0.01, checked: { inside: 79, of: 100 } })) };
const outlook = {
  first: "2025-01-01", last: "2026-12-21", sessions: 480, left_out: 2, days: 4, close: 109, by_volume: false, bar_minutes: 5, locked_from: null,
  bars, barrier_share: 0.25, kinds_tested: 12,
  levels: [{ key: "prev_high", name: "Last session high", group: "basic", price: 111, away: 0.018, days: 400, touches: 200, held: 90, resolved: 180, rate: 0.5, low: 0.43, high: 0.57, random: 0.49, p: 0.4, verdict: "chance" }],
  ranges: { day: span, week: span, vol_next: 0.01, vol_usual: 0.01 },
  probabilities: { day: [{ name: "Goes above the last session's high", all: count, like: { ...count, k: 0, n: 0, p: null } }], week: [{ name: "Goes above the last 5 sessions' high", all: count }], close_at: "top" },
};

describe("the next day view", () => {
  it("shows counts, says when a level is no better than chance, and asks for the chosen days", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(outlook)));
    vi.stubGlobal("fetch", fetch);
    render(<NextSession market="nse" symbol="NIFTY" name="Nifty 50" india />);
    expect(await screen.findByText(/4 sessions in 5 should stay between/)).toBeTruthy();
    expect(screen.getByText("No better than a random line")).toBeTruthy();
    expect(screen.getByText(/None of the levels below has held more often/)).toBeTruthy();
    expect(screen.getAllByText("30 of 60").length).toBeGreaterThan(0);
    expect(screen.getByText("No such day")).toBeTruthy();
    expect(String(fetch.mock.calls[0][0])).toContain("days=4");
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await screen.findByText(/4 sessions in 5 should stay between/);
    expect(String(fetch.mock.calls.at(-1)![0])).toContain("days=7");
  });
});
