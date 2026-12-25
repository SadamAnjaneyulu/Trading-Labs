// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MorningCard } from "../live/MorningCard";

const card = {
  date: "2026-12-23", open: 24000, data_to: "2026-12-22", stale: false, last_close: 23950, gap: 0.0021, vix: 13.2,
  sd: 0.0075, sd_points: 180, fitted_to: "2024-11-14", counted_from: "2020-07-01", locked_from: "2024-11-18",
  levels: [2, 1, -1, -2].map((sd) => ({ sd, price: 24000 + 180 * sd, reached: Math.abs(sd) === 1 ? 300 : 30, of: 1000 })),
  closes: [{ sd: 1, inside: 720, of: 1000 }, { sd: 2, inside: 950, of: 1000 }],
  size: { label: "calm", days: 400, range: 0.0075, over_1_percent: 24 },
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the 9:15 card", () => {
  it("asks for nothing until the open is given, then shows the levels and no trend call", async () => {
    const fetch = vi.fn(async () => Response.json(card));
    vi.stubGlobal("fetch", fetch);
    render(<MorningCard />);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Nifty open/), { target: { value: "24000" } });
    fireEvent.click(screen.getByRole("button", { name: "Show today" }));
    expect(await screen.findByText(/A calm day is expected/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/markets/morning?open=24000", expect.anything());
    expect(screen.getByText("+2 SD")).toBeTruthy();
    expect(screen.queryByText(/gives no range or trend call/)).toBeNull();
    expect(screen.getByText(/Expiry is now Tuesday/)).toBeTruthy();
    expect(screen.getByText(/held back: they are read here only as today's inputs/)).toBeTruthy();
  });
  it("reads again on a second press and warns on the old and new expiry days", async () => {
    let date = "2026-12-29";                                  // a Tuesday
    const fetch = vi.fn(async () => Response.json({ ...card, date, fitted_to: "2026-12-22" }));    // learned on new days too: still warns
    vi.stubGlobal("fetch", fetch);
    render(<MorningCard />);
    fireEvent.change(screen.getByLabelText(/Nifty open/), { target: { value: "24000" } });
    fireEvent.click(screen.getByRole("button", { name: "Show today" }));
    expect(await screen.findByText(/Tuesday is now Nifty's expiry day/)).toBeTruthy();
    date = "2026-12-31";                                      // a Thursday
    fireEvent.click(screen.getByRole("button", { name: "Show today" }));
    expect(await screen.findByText(/still treats Thursday as expiry day/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/does not say sell or buy/)).toBeTruthy();
  });
  it("says why when the card cannot be made", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "India VIX is not stored for 2026-12-22. Download it first." }, { status: 502 })));
    render(<MorningCard />);
    fireEvent.change(screen.getByLabelText(/Nifty open/), { target: { value: "24000" } });
    fireEvent.click(screen.getByRole("button", { name: "Show today" }));
    expect((await screen.findByRole("alert")).textContent).toContain("India VIX is not stored");
  });
});
