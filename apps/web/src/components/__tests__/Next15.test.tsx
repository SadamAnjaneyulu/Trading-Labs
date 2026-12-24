// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Next15 } from "../live/Next15";

const reading = {
  date: "2026-12-23", as_at: "10:15", until: "10:30", final: false, price: 24080, data_to: "2026-12-22", stale: false,
  fitted_to: "2024-11-14", counted_from: "2021-02-18", locked_from: "2024-11-18",
  up: { chance: 0.535, usually: 0.52, days: 821, high: { said: 0.57, happened: 0.56 }, low: { said: 0.48, happened: 0.5 } },
  sd: 0.0016, sd_points: 38, against_usual: 1.2,
  ranges: [{ sd: 1, low: 24042, high: 24118, inside: 670, of: 920 }, { sd: 2, low: 24004, high: 24156, inside: 874, of: 920 }],
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function start(data: object) {
  const fetch = vi.fn(async () => Response.json(data));
  vi.stubGlobal("fetch", fetch);
  render(<Next15 />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Read the next 15 minutes" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  return fetch;
}

describe("the next 15 minutes", () => {
  it("gives up, down and size with their record, and reads again after the next close", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T04:46:00Z") });
    const fetch = await start(reading);
    expect(screen.getByText(/Up 54%, down 46%/)).toBeTruthy();
    expect(screen.getByText(/Do not use the up or down chance/).closest("p")?.textContent).toMatch(/Failed on newer days/);
    expect(screen.getByText(/not a signal to trade/)).toBeTruthy();
    expect(document.body.textContent).toContain("Nifty ended higher 56% of the time");
    expect(screen.queryByText(/minutes are over/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000 + 20_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("marks the last reading as over when its time passes with the panel left open", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T09:31:00Z") });
    const fetch = await start({ ...reading, as_at: "15:00", until: "15:15", final: true });
    expect(screen.queryByText(/minutes are over/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
    expect(screen.getByText(/minutes are over/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("says so when the 15 minutes have already passed, and stops after the last reading", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T11:00:00Z") });
    const fetch = await start({ ...reading, as_at: "15:00", until: "15:15", final: true });
    expect(screen.getByText(/minutes are over/).textContent).toContain("last reading of the day");
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
