// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SimilarDays } from "@/components/live/SimilarDays";
import type { Similar } from "@/lib/live/similar";

const spread = { median: 0.1, p10: -0.5, p25: -0.2, p75: 0.3, p90: 0.6 };
const answer: Similar = {
  mark: 0, time: "09:15", unit: "pct", match: "since_open", prev_close: 25000, price: 25065, usual_range_pct: 0.9,
  today: { gap: 0.26, move: null }, used: { gap: [0.21, 0.31], move: null },
  history: { first: "2020-01-30", last: "2026-12-22", days: 1400 }, stored_to: "2026-12-22", n: 42, few: 30,
  horizons: [{ key: "close", label: "To the close", until: "15:30", n: 42, up: 26, down: 16, interval: [0.47, 0.75], base_up: 0.51, base_n: 1400,
    verdict: "usual", ...spread, base: spread, halves: [{ first: "2020-01-30", last: "2023-06-01", n: 20, up: 13, base_up: 0.52 }] }],
  reach: { up: 0.4, down: -0.3, base_up: 0.45, base_down: -0.45 }, yesterday: { n: 42, touched: 25, base: 0.5 },
  path: { times: ["09:15", "09:30"], p25: [0, -0.1], median: [0, 0.01], p75: [0, 0.1], base: [0, 0] },
  recent: [{ date: "2026-12-01", gap: 0.25, since_open: 0, rest: -0.4 }],
  both: [
    { unit: "pct", used: { gap: [0.21, 0.31], move: null }, n: 42, horizons: [{ key: "close", n: 42, up: 26, base_up: 0.51, verdict: "usual" }] },
    { unit: "points", used: { gap: [52, 78], move: null }, n: 38, horizons: [{ key: "close", n: 38, up: 17, base_up: 0.51, verdict: "usual" }] },
  ],
};

const asked: string[] = [];
const serve = () => vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  asked.push(url);
  if (url.startsWith("/api/markets/similar")) return Response.json(answer);
  return Response.json({ error: "Log in to ICICI on the Brokers page to load session bars.", login: true }, { status: 401 });
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); asked.length = 0; });

it("shows nothing as today without a feed, and answers a typed case with the count and the usual day", async () => {
  serve();
  render(<SimilarDays nifty paused={false} />);
  expect(await screen.findByText(/Log in to ICICI/)).toBeTruthy();
  expect(asked.filter((u) => u.startsWith("/api/markets/similar"))).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Look it up" }));
  expect(await screen.findByText(/42 past days looked like this at 09:15\. Nifty then closed higher on 26 \(62%\)\. On all days it did 51%\./)).toBeTruthy();
  expect(screen.getByText(/38 past days looked like this at 09:15\. Nifty then closed higher on 17 \(45%\)/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "By points" }).textContent).toContain("gap +52 to +78 points");
  expect(screen.getAllByText("No real difference from any other day")).toHaveLength(2);
  expect(asked.at(-1)).toContain("gap=65");
  expect(screen.queryByText(/not a tested edge/)).toBeNull();
});

it("is for Nifty only", () => {
  render(<SimilarDays nifty={false} paused={false} />);
  expect(screen.getByText(/Nifty 50 only/)).toBeTruthy();
});
