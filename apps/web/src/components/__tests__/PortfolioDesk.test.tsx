// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ brokerStatus: vi.fn(), loadPortfolio: vi.fn(), connectBroker: vi.fn(), startBrokerLogin: vi.fn() }));
vi.mock("@/app/brokerActions", () => actions);
import { PortfolioDesk, totals } from "@/components/PortfolioDesk";
import { BROKER_IDS, type BrokerId, type BrokerStatus, type Portfolio } from "@/lib/brokers/types";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

const status = (id: BrokerId, over: Partial<BrokerStatus> = {}): BrokerStatus =>
  ({ id, saved: false, masked: "", account: "", loggedInUntil: null, hasSecret: false, ...over });
const all = (over: Partial<Record<BrokerId, Partial<BrokerStatus>>> = {}) => BROKER_IDS.map((id) => status(id, over[id]));
const on = { saved: true, loggedInUntil: "2030-01-01T00:00:00Z", hasSecret: true };
const book = (over: Partial<Portfolio> = {}): Portfolio => ({ holdings: [], positions: [], funds: [], orders: [], notes: [], ...over });
const reply = (statuses: BrokerStatus[], portfolio: Portfolio) => ({ ok: true, data: { statuses, portfolio } });
const region = (name: string) => within(screen.getByRole("region", { name }));
/** Lets the pending reads land, then moves the clock on. */
const pass = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

it("totals only the holdings that have both a cost and a price", () => {
  const row = { symbol: "A", exchange: "NSE", product: "", pnl: null };
  expect(totals([{ ...row, quantity: 2, average: 100, last: 110 }, { ...row, quantity: 5, average: 10, last: null }]))
    .toEqual({ value: 220, cost: 200, pnl: 20, left: 1 });
  expect(totals([{ ...row, quantity: 1, average: null, last: 5 }])).toEqual({ value: null, cost: null, pnl: null, left: 1 });
});

it("shows balance, P&L and orders from every connected broker in one place", async () => {
  const list = all({ zerodha: on, dhan: on });
  const line = { exchange: "NSE", product: "MIS", average: 100, last: 110 };
  const bought = { id: "1", symbol: "INFY", exchange: "NSE", product: "MIS", side: "Buy" as const, type: "MARKET", quantity: 1, filled: 1, price: null, average: 100, status: "Complete", at: "2026-12-24 09:20:00", note: "" };
  actions.loadPortfolio.mockImplementation(async (id: BrokerId) => reply(list, id === "zerodha"
    ? book({ funds: [{ label: "Available to trade", value: 750 }, { label: "Margin in use", value: 250 }], positions: [{ ...line, symbol: "INFY", quantity: 1, pnl: 100 }],
        orders: [bought, { ...bought, id: "2", symbol: "SBIN", filled: 0, average: null, status: "Rejected", note: "Insufficient funds." }] })
    : book({ positions: [{ ...line, symbol: "TCS", quantity: 0, pnl: -30 }] })));
  render(<PortfolioDesk initial={list} />);
  expect(screen.queryByText("No positions.")).toBeNull(); // nothing is claimed before the brokers answer
  await pass();
  const pnl = region("Profit and loss");
  expect(pnl.getByText("+70.00")).toBeTruthy();
  expect(pnl.getByText("+100.00")).toBeTruthy(); // open
  expect(pnl.getByText("-30.00")).toBeTruthy(); // closed
  expect(within(screen.getByRole("group", { name: "Zerodha balance" })).getByText("₹750.00")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Zerodha margin in use" }).getAttribute("aria-valuenow")).toBe("25");
  expect(region("Account activity").getByText("TCS")).toBeTruthy();
  // A rejected order is raised above the tables, and one press shows it.
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  const orders = within(screen.getByRole("table", { name: "Today's orders" }));
  expect(orders.getByText("SBIN")).toBeTruthy();
  expect(orders.queryByText("INFY")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All 2" }));
  expect(within(screen.getByRole("table", { name: "Today's orders" })).getByText("INFY")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /Holdings/ }));
  expect(screen.getByText("No holdings.")).toBeTruthy();
});

it("draws the day's P&L from what it has read, and never from a failed read", async () => {
  localStorage.clear();
  const list = all({ dhan: on });
  const at = (pnl: number) => reply(list, book({ positions: [{ symbol: "TCS", exchange: "NSE", product: "MIS", quantity: 1, average: 100, last: 110, pnl }] }));
  actions.loadPortfolio.mockResolvedValueOnce(at(500)).mockResolvedValueOnce(at(-200)).mockResolvedValue({ ok: false, error: "Unavailable" });
  actions.brokerStatus.mockResolvedValue({ ok: true, data: list });
  render(<PortfolioDesk initial={list} />);
  await pass();
  await pass(15_000);
  await pass(60_000);
  const pnl = region("Profit and loss");
  expect(pnl.getByText("Highest seen").nextSibling!.textContent).toBe("+500.00");
  expect(pnl.getByText("Down from high").nextSibling!.textContent).toBe("-700.00");
  expect(JSON.parse(localStorage.getItem("tl.pnl.v1")!).points.map((p: number[]) => p[1])).toEqual([500, -200]);
});

it("updates by itself, waits longer after a failed read, and marks the old figures", async () => {
  const list = all({ dhan: on });
  actions.loadPortfolio.mockResolvedValueOnce(reply(list, book())).mockResolvedValue({ ok: false, error: "Unavailable" });
  actions.brokerStatus.mockResolvedValue({ ok: true, data: list });
  render(<PortfolioDesk initial={list} />);
  await pass();
  await pass(15_000);
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Not up to date: Dhan as of/)).toBeTruthy();
  await pass(45_000);
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(2);
  await pass(20_000);
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await pass(300_000);
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(3);
});

it("drops an account whose login has ended and offers to log in again", async () => {
  const list = all({ zerodha: on });
  actions.loadPortfolio.mockResolvedValue({ ok: false, error: "Zerodha refused the login. Log in again." });
  actions.brokerStatus.mockResolvedValue({ ok: true, data: all({ zerodha: { saved: true } }) });
  render(<PortfolioDesk initial={list} />);
  await pass();
  expect(screen.getByRole("alert").textContent).toMatch(/refused the login/);
  expect(screen.getByRole("button", { name: "Log in to Zerodha" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Profit and loss" })).toBeNull();
});

it("asks ICICI without a secret key for nothing, and lists every broker when there is no account", async () => {
  render(<PortfolioDesk initial={all({ icici: { saved: true, loggedInUntil: on.loggedInUntil } })} />);
  await pass(60_000);
  expect(actions.loadPortfolio).not.toHaveBeenCalled();
  expect(screen.getByText("Market prices only")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Add the secret key for ICICI Direct" }).getAttribute("href")).toBe("/app/brokers#icici");
  cleanup();
  render(<PortfolioDesk initial={all()} />);
  for (const [id, name] of [["zerodha", "Zerodha"], ["upstox", "Upstox"], ["dhan", "Dhan"], ["groww", "Groww"], ["icici", "ICICI Direct"]]) {
    expect(screen.getByRole("link", { name: `Connect ${name}` }).getAttribute("href")).toBe(`/app/brokers#${id}`);
  }
  expect(screen.queryByRole("region", { name: "Profit and loss" })).toBeNull(); // no figures are drawn for no account
});

it("logs in to a saved broker from the page and then reads its account", async () => {
  const off = all({ groww: { saved: true }, zerodha: { saved: true }, dhan: { saved: true } });
  const live = all({ groww: on, zerodha: { saved: true }, dhan: { saved: true } });
  actions.connectBroker.mockResolvedValue({ ok: true, data: live });
  actions.startBrokerLogin.mockResolvedValue({ ok: false, error: "Save your Zerodha keys first." });
  actions.loadPortfolio.mockResolvedValue(reply(live, book({ funds: [{ label: "Clear cash", value: 90 }] })));
  render(<PortfolioDesk initial={off} />);
  await pass();
  // Dhan is logged in by pasting a token, which is done on Brokers.
  expect(screen.getByRole("link", { name: "Reconnect Dhan" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Log in to Zerodha" }));
  await pass();
  expect(screen.getByRole("alert").textContent).toBe("Save your Zerodha keys first.");
  // Groww logs in from its saved key, with no trip to another page.
  fireEvent.click(screen.getByRole("button", { name: "Log in to Groww" }));
  await pass();
  expect(actions.connectBroker).toHaveBeenCalledWith("groww");
  expect(within(screen.getByRole("group", { name: "Groww balance" })).getByText("₹90.00")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("region", { name: "Logins needed" }).textContent).toMatch(/Zerodha, Dhan/);
  // Clear cash is not what is left to trade, so it is not repeated under that name.
  expect(region("Profit and loss").queryByText("Available to trade")).toBeNull();
});
