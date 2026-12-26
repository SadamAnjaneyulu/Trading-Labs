// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarketDesk } from "@/components/MarketDesk";

const where = vi.hoisted(() => ({ path: "/app/markets", query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => where.path, useSearchParams: () => new URLSearchParams(where.query), useRouter: () => ({ push() {} }) }));
vi.mock("@/app/actions", () => ({ marketCoverage: vi.fn() }));
vi.mock("@/app/cryptoActions", () => ({ studyOrderBook: vi.fn() }));

class SilentSource {
  static CLOSED = 2;
  addEventListener() {}
  close() {}
}
class SilentSocket {
  close() {}
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", SilentSource);
  vi.stubGlobal("WebSocket", SilentSocket);
  // No answer ever arrives: every view must be findable without one.
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (path: string, query = "") => { Object.assign(where, { path, query }); return render(<MarketDesk>{null}</MarketDesk>); };

it("lists every view as a tab that keeps the instrument, before any quote has arrived", () => {
  show("/app/markets", "at=crypto:BTC");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Bitcoin, BTC");
  const tabs = within(screen.getByRole("navigation", { name: "Views of this instrument" }));
  for (const name of ["Day view", "Option chain", "Volatility surface", "GARCH", "Order book", "Past days"]) {
    expect(tabs.getByRole("link", { name }).getAttribute("href")).toMatch(/\?at=crypto%3ABTC$/);
  }
});

it("opens on the instrument used last, and an address wins over it", () => {
  localStorage.setItem("tl-instrument", "india:CNXBAN");
  const first = show("/app/markets");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Bank Nifty");
  first.unmount();
  show("/app/markets", "at=crypto:ETH");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Ethereum, ETH");
  expect(localStorage.getItem("tl-instrument")).toBe("crypto:ETH");
});

it("says why a stock has no option chain instead of showing another instrument's", () => {
  show("/app/markets/chain", "at=india:RELIND");
  expect(screen.getByText(/Stock options are not read here/)).toBeTruthy();
  expect(screen.queryByText(/options$/)).toBeNull();
});

it("shows the coin's own book first and its options on request", () => {
  show("/app/markets/book", "at=crypto:BTC");
  const options = screen.getByRole("button", { name: "Its options" });
  expect(screen.getByRole("button", { name: "The coin" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(options);
  expect(options.getAttribute("aria-pressed")).toBe("true");
});

it("changes instrument by changing the address alone, without asking the server", () => {
  const push = vi.spyOn(window.history, "pushState");
  show("/app/markets", "at=crypto:BTC");
  const link = within(screen.getByRole("complementary", { name: "Instruments" })).getByRole("link", { name: "Ethereum, ETH" });
  expect(fireEvent.click(link)).toBe(false); // the link's own navigation is stopped
  expect(push).toHaveBeenCalledWith(null, "", "/app/markets?at=crypto%3AETH");
  push.mockClear();
  fireEvent.click(link, { ctrlKey: true }); // opening in a new tab stays the browser's job
  expect(push).not.toHaveBeenCalled();
  push.mockRestore();
});

it("opens one group of instruments at a time, starting with the chosen one's", () => {
  show("/app/markets", "at=crypto:BTC");
  const list = within(screen.getByRole("complementary", { name: "Instruments" }));
  const group = (name: RegExp) => list.getByRole("button", { name });
  expect(group(/^Crypto/).getAttribute("aria-expanded")).toBe("true");
  expect(list.queryByRole("link", { name: "Nifty 50" })).toBeNull();
  fireEvent.click(group(/^Indian indices/));
  expect(list.getByRole("link", { name: "Nifty 50" }).getAttribute("href")).toBe("/app/markets?at=india%3ANIFTY");
  expect(list.queryByRole("link", { name: "Ethereum, ETH" })).toBeNull();
  fireEvent.click(group(/^US stored/));
  expect(list.getByText(/Prices imported under/)).toBeTruthy();
  fireEvent.click(group(/^US stocks/));
  expect(list.getByRole("link", { name: "SPY · S&P 500 ETF" }).getAttribute("href")).toBe("/app/markets?at=us%3ASPY");
  expect(list.getByRole("textbox", { name: "US ticker" })).toBeTruthy();
});

it("opens a live US ticker on the Day view with its own price feed", () => {
  show("/app/markets", "at=us:AMD");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("AMD");
  expect(fetch).toHaveBeenCalledWith("/api/live/bars?venue=us&product=stock&symbol=AMD", expect.anything());
  expect(fetch).toHaveBeenCalledWith("/api/live/usquote?product=stock&symbol=AMD", expect.anything());
  const list = within(screen.getByRole("complementary", { name: "Instruments" }));
  expect(list.getByRole("button", { name: /^US stocks/ }).getAttribute("aria-expanded")).toBe("true");
  expect(list.getByRole("link", { name: "AMD" }).getAttribute("aria-current")).toBe("true");
});

it("reads GARCH from past days, also for a stock that has no options", () => {
  show("/app/markets/garch", "at=india:RELIND");
  expect(fetch).toHaveBeenCalledWith("/api/markets/garch?market=nse&symbol=RELIANCE&ahead=60", expect.anything());
  expect(screen.queryByText(/Stock options are not read here/)).toBeNull();
});
