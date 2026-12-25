// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Blocks15 } from "../live/Blocks15";

const range = (low: number, high: number) => ({ low, high, points: (high - low) / 2 });
const ranges = (mid: number) => ({
  ends: { "70": range(mid - 15, mid + 15), "80": range(mid - 20, mid + 20), "90": range(mid - 30, mid + 30) },
  stays: { "70": range(mid - 25, mid + 25), "80": range(mid - 30, mid + 30), "90": range(mid - 40, mid + 40) },
});
const rate = (ended: number, stayed: number) => ({ blocks: 22547, ended_inside: ended, stayed_inside: stayed, points: 30 });
const record = {
  ends: { "70": rate(0.701, 0.417), "80": rate(0.8, 0.612), "90": rate(0.898, 0.799) },
  stays: { "70": rate(0.846, 0.699), "80": rate(0.897, 0.799), "90": rate(0.947, 0.898) },
};
const reading = {
  symbol: "NIFTY", date: "2026-12-23", as_at: "09:35", final: false, price: 24105, data_to: "2026-12-22", stale: false,
  fitted_to: "2024-11-14", counted_from: "2021-02-16", locked_from: "2024-11-18", record, opening: record,
  blocks: [
    { from: "09:15", to: "09:30", price: 24000, done: true, ranges: ranges(24000), seen: { high: 24035, low: 23990, close: 24010 } },
    { from: "09:30", to: "09:45", price: 24100, done: false, ranges: ranges(24100), seen: { high: 24110, low: 24095, close: 24105 } },
  ],
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the 15 minute ranges", () => {
  it("shows the running block, what held before and which of today's blocks held", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T04:06:00Z") });
    const fetch = vi.fn(async () => Response.json(reading));
    vi.stubGlobal("fetch", fetch);
    render(<Blocks15 symbol="NIFTY" name="Nifty 50" />);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show today’s ranges".replace("’", "'") }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(fetch).toHaveBeenCalledWith("/api/markets/blocks15?symbol=NIFTY", expect.anything());
    const text = () => document.body.textContent!;
    expect(text()).toContain("09:30 to 09:45: fixed at 09:30 from 24,100");
    expect(text()).toContain("0 of 1 finished blocks");                 // 80%: the first block went to 24,035, over 24,030
    expect(text()).not.toContain("not which way"); // teaching notes are kept off the screen
    fireEvent.click(screen.getByRole("button", { name: "90%" }));
    expect(text()).toContain("1 of 1 finished blocks");
  });
});
