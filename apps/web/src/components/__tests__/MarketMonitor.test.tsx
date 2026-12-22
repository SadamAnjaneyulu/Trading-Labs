// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarketMonitor } from "@/components/live/MarketMonitor";

vi.mock("@/app/actions", () => ({ marketCoverage: vi.fn() }));

class SilentSource {
  static CLOSED = 2;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("EventSource", SilentSource);
  // No answer ever arrives: the views must be findable without one.
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("lists every option view before any quote has arrived", () => {
  render(<MarketMonitor />);
  for (const name of ["Day view", "Option chain", "Volatility surface", "GARCH and Monte Carlo", "Order book"]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "GARCH and Monte Carlo" }));
  expect(screen.getByRole("heading", { name: "GARCH and Monte Carlo" })).toBeTruthy();
  expect(screen.getByText(/simulated prices at expiry/)).toBeTruthy();
});

it("switches to options when an option view is picked on another product", () => {
  render(<MarketMonitor />);
  const product = screen.getByRole("combobox", { name: "Product" }) as HTMLSelectElement;
  fireEvent.change(product, { target: { value: "stock" } });
  expect(screen.getByText(/Stock options are not covered/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Volatility surface" }));
  expect(product.value).toBe("options");
  expect((screen.getByRole("combobox", { name: "Instrument" }) as HTMLSelectElement).value).toBe("NIFTY");
  expect(screen.getByRole("heading", { name: "Volatility surface" })).toBeTruthy();
});
