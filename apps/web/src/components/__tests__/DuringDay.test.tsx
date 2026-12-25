// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuringDay } from "../live/DuringDay";

const reading = {
  date: "2026-12-23", as_at: "10:15", final: false, open: 24000, price: 24080, data_to: "2026-12-22", stale: false,
  fitted_to: "2024-11-14", counted_from: "2021-02-18", locked_from: null, label: "hotter", reading: 1.14,
  followed: { days: 260, moved: 1.15 }, sd: 0.006, sd_points: 145,
  levels: [2, 1, -1, -2].map((sd) => ({ sd, price: 24080 + 145 * sd, reached: 30, of: 900 })),
  closes: [{ sd: 1, inside: 660, of: 900 }, { sd: 2, inside: 855, of: 900 }],
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the reading during the day", () => {
  it("starts only when asked, then reads again after the next 5 minute close", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T04:46:00Z") });
    const fetch = vi.fn(async () => Response.json(reading));
    vi.stubGlobal("fetch", fetch);
    render(<DuringDay />);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Read today so far" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByText(/running hotter than expected/)).toBeTruthy();
    expect(screen.queryByText(/no signal to trade/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000 + 20_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("says why and stops when ICICI is not logged in", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ error: "Log in to ICICI on the Brokers page to load session bars.", login: true }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    render(<DuringDay />);
    fireEvent.click(screen.getByRole("button", { name: "Read today so far" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000); });
    expect(screen.getByRole("alert").textContent).toContain("Log in to ICICI");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
