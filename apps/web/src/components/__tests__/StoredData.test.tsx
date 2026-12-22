// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoredSeries } from "@/lib/engine";
import { StoredData, type HoldingsResult } from "../StoredData";

const { optionExpiry, refreshHoldings } = vi.hoisted(() => ({ optionExpiry: vi.fn(), refreshHoldings: vi.fn() }));
vi.mock("@/app/actions", () => ({ optionExpiry, refreshHoldings }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const s = (symbol: string, more: Partial<StoredSeries> = {}): StoredSeries =>
  ({ market: "nse", symbol, timeframe: "1m", rows: 100, first: "2020-01-01 03:45:00", last: "2026-12-18 10:00:00", sessions: 9, bytes: 1e6, from_year: 2020, to_year: 2026, ...more });
const stocks = Array.from({ length: 1600 }, (_, i) => s(`STK${String(i).padStart(4, "0")}`));
const result: HoldingsResult = { error: null, data: {
  series: [s("NIFTY"), s("NIFTY_FUT_2026-01-27"), ...stocks, s("M_M", { rows: null, first: null, last: null, sessions: null })],
  options: [{ market: "nse", underlying: "NIFTY", expiry: "2026-01-06", bytes: 3e6 }, { market: "nse", underlying: "NIFTY", expiry: "2025-12-30", bytes: 3e6 }],
  uncounted: 1, as_of: "2026-12-22T01:00:00+00:00" } };
const show = async (r: HoldingsResult, onUse = vi.fn()) => {
  const p = Promise.resolve(r);
  await act(async () => { render(<Suspense fallback="…"><StoredData holdings={p} isAdmin={false} onUse={onUse} /></Suspense>); });
  return onUse;
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("StoredData", () => {
  it("starts closed, then opens a group to its kinds and fills the bar viewer", async () => {
    const onUse = await show(result);
    expect(screen.queryByRole("table")).toBeNull();
    press(/^Nifty 50/);
    expect(screen.getByRole("button", { name: /^Index 1/ }).getAttribute("aria-pressed")).toBe("true");
    press(/^Futures 1/);
    expect(screen.getByRole("cell", { name: "2026-01-27" })).toBeTruthy();
    press("Look at bars of NIFTY_FUT_2026-01-27 1m");
    expect(onUse.mock.calls[0][0].symbol).toBe("NIFTY_FUT_2026-01-27");
  });

  it("draws 25 of 1,601 stocks and finds one by name, as typed on NSE", async () => {
    await show(result);
    press(/^Stocks/);
    expect(screen.getAllByRole("row")).toHaveLength(26);
    press("Next");
    expect(screen.getByRole("status").textContent).toBe("26 to 50 of 1,601");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "m&m" } });
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByRole("cell", { name: "not counted yet" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.getByText("Nothing stored matches zzz.")).toBeTruthy();
  });

  it("lists option expiries by year and opens one to its strikes", async () => {
    optionExpiry.mockResolvedValue({ ok: true, data: { rows: 7, first: "2025-12-01 04:00:00", last: "2025-12-30 10:00:00", strikes: [{ strike: 26000, call_bars: 4, call_volume: 10, put_bars: 3, put_volume: 5 }] } });
    await show(result);
    press(/^Nifty 50/);
    press(/^Options 2/);
    expect(screen.queryByRole("cell", { name: "2025-12-30" })).toBeNull();
    press("2025");
    await act(async () => press("Show strikes of 2025-12-30"));
    expect(optionExpiry).toHaveBeenCalledWith({ market: "nse", underlying: "NIFTY", expiry: "2025-12-30" });
    expect(screen.getByRole("cell", { name: "26,000" })).toBeTruthy();
    press("Back to expiries");
    expect(screen.getByRole("cell", { name: "2025-12-30" })).toBeTruthy();
  });

  it("shows why the list could not be read", async () => {
    await show({ data: null, error: "Market data storage error: list failed: SlowDown" });
    expect(screen.getByRole("alert").textContent).toContain("SlowDown");
  });
});
