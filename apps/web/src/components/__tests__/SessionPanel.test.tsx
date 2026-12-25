// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPanel } from "../live/SessionPanel";
import { publishTick } from "@/lib/live/indexTick";

type Drawn = { levels?: { label: string; price: number }[]; drawKey?: string; volumeNote?: string; bars: { close: number; volume?: number }[] };
const chart = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("../live/PriceChart", async (original) => ({
  ...(await original<typeof import("../live/PriceChart")>()),
  PriceChart: (props: { extras?: import("react").ReactNode }) => { chart.props = props; return <>{props.extras}</>; },   // the chart holds the on/off chips
}));
const drawn = () => chart.props as Drawn;
const level = (label: string) => drawn().levels?.find((l) => l.label === label)?.price;

const open = Date.parse("2026-12-24T09:15:00+05:30");
let close = 25000;
const bars = () => Array.from({ length: 20 }, (_, i) => ({ at: open + i * 60_000, open: i ? close : 25000, high: close + 5, low: 24990, close }));
const profile = { first: "2026-09-21", last: "2026-12-23", sessions: 60, points: Array.from({ length: 40 }, () => ({ low: -0.008, high: 0.01, rv50: 0.001, coverage: 0.8 })) };
const morning = {
  date: "2026-12-24", open: 25000, data_to: "2026-12-23", stale: false,
  levels: [2, 1, -1, -2].map((sd) => ({ sd, price: 25000 + sd * 150, reached: 18, of: 100 })),
};
let asked: string[] = [];

beforeEach(() => {
  close = 25000; asked = [];
  vi.useFakeTimers({ now: Date.parse("2026-12-24T09:35:10+05:30") });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url);
    if (url.startsWith("/api/live/futures")) return Response.json({ dates: ["2026-12-29", "2027-01-26"] });
    if (url.startsWith("/api/live/bars")) return Response.json({ bars: url.includes("product=future") ? bars().map((b) => ({ ...b, close: 1, volume: 40 })) : bars(), source: "ICICI" });
    if (url.startsWith("/api/live/history")) return Response.json({ bars: [], source: "ICICI" });
    if (url.startsWith("/api/live/profile")) return Response.json(profile);
    if (url.startsWith("/api/markets/morning?")) return Response.json(morning);
    return Response.json({ error: "Not here." }, { status: 502 });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

const show = async (symbol: string, code: string) => {
  render(<SessionPanel venue="india" query={`venue=india&product=cash&symbol=${code}`} profile={`market=nse&symbol=${symbol}`} name={symbol} paused={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
};
const later = () => act(async () => { await vi.advanceTimersByTimeAsync(65_000); });

describe("today's levels on the day view", () => {
  it("stay where the open put them while the price moves", async () => {
    await show("BANKNIFTY", "CNXBAN");
    expect([level("Day upper level"), level("Day lower level")]).toEqual([25250, 24800]);
    close = 25200;
    await later();
    expect(drawn().bars.at(-1)!.close).toBe(25200);
    expect([level("Day upper level"), level("Day lower level")]).toEqual([25250, 24800]);
    expect(asked).toContain("/api/live/profile?market=nse&symbol=BANKNIFTY&day=2026-12-24");
    expect(asked.some((u) => u.startsWith("/api/markets/"))).toBe(false);          // the Nifty forecasts are not borrowed
    fireEvent.click(screen.getByRole("button", { name: "Update from now" }));
    expect(level("Usual high from now")).toBe(25200 * 1.01);                       // shown apart, and only when asked
    expect(level("Day upper level")).toBe(25250);
  });
  it("takes an index's volume from its nearest future, keeps the index prices and says which contract", async () => {
    await show("NIFTY", "NIFTY");
    expect(asked).toContain("/api/live/bars?venue=india&product=future&symbol=NIFTY&expiry=2026-12-29");
    expect(asked).toContain("/api/live/history?venue=india&product=future&symbol=NIFTY&expiry=2026-12-29&tf=5");
    expect(drawn().bars[0]).toMatchObject({ close: 25000, volume: 200 });                  // five one minute bars of 40
    expect(drawn().volumeNote).toContain("the 2026-12-29 NIFTY future");
  });
  it("uses the 9:15 forecast for Nifty, with the open filled in, and moves with a live index tick", async () => {
    await show("NIFTY", "NIFTY");
    expect(asked).toContain("/api/markets/morning?open=25000");
    expect([level("+1 SD"), level("−2 SD")]).toEqual([25150, 24700]);
    expect(drawn().drawKey).toBe("india:cash:NIFTY");
    await act(async () => { publishTick("NIFTY", { price: 25111, at: Date.now() }); });
    expect(drawn().bars.at(-1)!.close).toBe(25111);
    expect(screen.getByText(/^Live ·/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(75_000); });         // the stream has gone quiet
    expect(drawn().bars.at(-1)!.close).toBe(25000);
    expect(screen.getByText(/^Live, once a minute/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Today’s levels" }));
    expect(level("+1 SD")).toBeUndefined();
    expect(localStorage.getItem("tl-overlays")).toContain('"levels":false');
  });
  it("opens a full forecast under the chart on request", async () => {
    await show("NIFTY", "NIFTY");
    expect(screen.queryByRole("region", { name: "The 9:15 card" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "9:15 forecast" }));
    expect(screen.getByRole("region", { name: "The 9:15 card" })).toBeTruthy();
  });
});
