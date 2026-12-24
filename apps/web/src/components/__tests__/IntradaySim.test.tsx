// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntradaySim } from "@/components/live/IntradaySim";
import { random } from "@/lib/live/intraday";

const MINUTE = 60_000;
/** Thursday 24 Dec 2026, 11:02 IST. */
const NOW = Date.parse("2026-12-24T11:02:00+05:30");

/** Forty weekdays of 5 minute bars up to NOW, and today's one minute bars. */
function market() {
  const next = random(11), five: object[] = [], one: object[] = [], daily: object[] = [];
  let price = 25_000;
  const days: string[] = [];
  for (let t = NOW; days.length < 41; t -= 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (![0, 6].includes(new Date(d).getUTCDay())) days.unshift(d);
  }
  for (const [n, d] of days.entries()) {
    const open = Date.parse(`${d}T09:15:00+05:30`), today = n === days.length - 1;
    price *= Math.exp(0.003 * (next() - 0.5));
    for (let m = 0; m < 375; m += today ? 1 : 5) {
      const at = open + m * MINUTE;
      if (today && at + MINUTE > NOW) break;
      const from = price;
      price *= Math.exp((next() - 0.5) * (today ? 0.0006 : 0.0014) * (m < 30 ? 2 : 1));
      (today ? one : five).push({ at, open: from, high: Math.max(from, price), low: Math.min(from, price), close: price });
    }
    if (!today) daily.push({ at: Date.parse(`${d}T00:00:00+05:30`), open: price, high: price, low: price, close: price });
  }
  // Older daily closes, so that GARCH has enough.
  for (let i = 1; i <= 300; i++) daily.push({ at: Date.parse(`${days[0]}T00:00:00+05:30`) - i * 86_400_000, open: 24_000, high: 24_000, low: 24_000, close: 24_000 + i });
  return { five, one, daily };
}

let asked: { url: string; body?: string }[] = [];
beforeEach(() => {
  asked = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const data = market();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    asked.push({ url, body: init?.body });
    if (url.startsWith("/api/live/forecast")) return Response.json({ garch: { next_var: 0.008 ** 2 } });
    if (url.startsWith("/api/live/bars")) return Response.json({ bars: data.one });
    return Response.json({ bars: url.includes("tf=1440") ? data.daily : data.five });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the simulation to the close", () => {
  it("runs from today's price, fits GARCH without today, and tests a target and a stop", async () => {
    const { container } = render(<IntradaySim where="india" symbol="NIFTY" paused={false} />);
    expect(await screen.findByRole("heading", { name: /From [\d,]+, 9 in 10 paths close between [\d,]+ and [\d,]+ today/ })).toBeTruthy();
    expect(screen.getByText(/Set at the open and not moved since/)).toBeTruthy();
    const sent = JSON.parse(asked.find((a) => a.url === "/api/live/forecast")!.body!);
    expect(sent.closes.length).toBeGreaterThanOrEqual(251);
    expect(screen.getByText(/to 23 Dec/)).toBeTruthy();
    const read = () => screen.getByRole("status").textContent!;
    expect(read()).toMatch(/Buy at [\d,]+, now: target first \d+%, stop first \d+%, neither by 15:30 \d+%\./);
    const near = read();
    fireEvent.change(screen.getByLabelText("Target, points"), { target: { value: "500" } });
    expect(read()).not.toBe(near);
    expect(read()).toMatch(/target first 0%/);
    fireEvent.change(screen.getByLabelText("Target, points"), { target: { value: "" } });
    if (process.env.DUMP) writeFileSync(process.env.DUMP, container.innerHTML);
  });

  it("shows the next session when the market is shut", async () => {
    vi.setSystemTime(Date.parse("2026-12-25T11:00:00+05:30") + 2 * 86_400_000);
    render(<IntradaySim where="india" symbol="NIFTY" paused={false} />);
    expect(await screen.findByRole("heading", { name: /Next session: 9 in 10 paths close between/ })).toBeTruthy();
    expect(screen.getByText(/The market is shut/)).toBeTruthy();
  });
});
