// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  brokerStatus: vi.fn(), connectBroker: vi.fn(), disconnectBroker: vi.fn(), loadPortfolio: vi.fn(), saveBrokerKeys: vi.fn(), startBrokerLogin: vi.fn(),
}));
vi.mock("@/app/brokerActions", () => actions);
import { BrokerDesk, totals } from "@/components/BrokerDesk";
import { BROKER_IDS, type BrokerId, type BrokerStatus } from "@/lib/brokers/types";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

const status = (id: BrokerId, over: Partial<BrokerStatus> = {}): BrokerStatus =>
  ({ id, saved: false, masked: "", account: "", loggedInUntil: null, hasSecret: false, ...over });
const all = (over: Partial<Record<BrokerId, Partial<BrokerStatus>>> = {}) => BROKER_IDS.map((id) => status(id, over[id]));
const redirects = Object.fromEntries(BROKER_IDS.map((id) => [id, `https://x.test/api/brokers/callback/${id}`])) as Record<BrokerId, string>;
const card = (name: string) => within(screen.getByRole("region", { name: `Connect ${name}` }));

it("totals only the holdings that have both a cost and a price", () => {
  const row = { symbol: "A", exchange: "NSE", product: "", pnl: null };
  expect(totals([{ ...row, quantity: 2, average: 100, last: 110 }, { ...row, quantity: 5, average: 10, last: null }]))
    .toEqual({ value: 220, cost: 200, pnl: 20, left: 1 });
  expect(totals([{ ...row, quantity: 1, average: null, last: 5 }])).toEqual({ value: null, cost: null, pnl: null, left: 1 });
});

it("saves a broker's keys and then offers its login", async () => {
  actions.saveBrokerKeys.mockResolvedValue({ ok: true, data: all({ zerodha: { saved: true, masked: "••••1234", hasSecret: true } }) });
  actions.startBrokerLogin.mockResolvedValue({ ok: false, error: "stay" });
  render(<BrokerDesk initial={all()} redirects={redirects} justConnected={null} loginError={null} />);
  const zerodha = card("Zerodha");
  fireEvent.change(zerodha.getByLabelText("API key"), { target: { value: "key-1234" } });
  fireEvent.change(zerodha.getByLabelText("API secret"), { target: { value: "secret-1" } });
  fireEvent.click(zerodha.getByRole("button", { name: "Save and log in" }));
  await waitFor(() => expect(card("Zerodha").getByRole("button", { name: "Log in to Zerodha" })).toBeTruthy());
  expect(actions.saveBrokerKeys).toHaveBeenCalledWith("zerodha", { key: "key-1234", secret: "secret-1" });
  expect(card("Zerodha").queryByLabelText("API key")).toBeNull();
  await waitFor(() => expect(actions.startBrokerLogin).toHaveBeenCalledWith("zerodha"));
});

it("reads and shows the portfolio of a logged in broker", async () => {
  const list = all({ dhan: { saved: true, loggedInUntil: "2026-12-23T04:00:00Z", account: "1100" } });
  actions.loadPortfolio.mockResolvedValue({ ok: true, data: { statuses: list, portfolio: {
    holdings: [{ symbol: "HDFCBANK", exchange: "ALL", product: "", quantity: 10, average: 1500, last: 1600, pnl: 1000 }],
    positions: [], funds: [{ label: "Available to trade", value: 5000 }], notes: [],
  } } });
  render(<BrokerDesk initial={list} redirects={redirects} justConnected={null} loginError={null} />);
  await screen.findByText("HDFCBANK");
  expect(screen.getByText("16,000.00")).toBeTruthy();
  expect(screen.getByText("No positions.")).toBeTruthy();
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(1);
});

it("refreshes only when opted in and suspends after a failed portfolio read", async () => {
  const list = all({ dhan: { saved: true, loggedInUntil: new Date(Date.now() + 600_000).toISOString() } });
  actions.loadPortfolio.mockResolvedValueOnce({ ok: true, data: { statuses: list, portfolio: {
    positions: [], notes: [],
  } } }).mockResolvedValue({ ok: false, error: "Unavailable" });
  actions.brokerStatus.mockResolvedValue({ ok: true, data: list });
  render(<BrokerDesk initial={list} redirects={redirects} justConnected={null} loginError={null} />);
  await screen.findByText("No positions.");
  vi.useFakeTimers();
  const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); };
  await tick();
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByLabelText("Refresh every minute"));
  await tick();
  expect(screen.getByText(/Auto-refresh suspended/)).toBeTruthy();
  await tick();
  expect(actions.loadPortfolio).toHaveBeenCalledTimes(2);
});

it("saves a Groww TOTP token and says what each broker still needs from the user", async () => {
  actions.saveBrokerKeys.mockResolvedValue({ ok: true, data: all({ groww: { saved: true, renews: true, problem: "Groww refused the login." } }) });
  render(<BrokerDesk initial={all()} redirects={redirects} justConnected={null} loginError={null} />);
  const groww = card("Groww");
  fireEvent.change(groww.getByLabelText("TOTP token"), { target: { value: "token-1" } });
  fireEvent.change(groww.getByLabelText("TOTP secret"), { target: { value: "JBSWY3DPEHPK3PXP" } });
  fireEvent.click(groww.getByRole("button", { name: "Save and connect" }));
  await waitFor(() => expect(card("Groww").getByText("Needs attention")).toBeTruthy());
  expect(actions.saveBrokerKeys).toHaveBeenCalledWith("groww", { key: "token-1", secret: "JBSWY3DPEHPK3PXP", totp: true });
  expect(card("Dhan").getByText(/The site renews it for you/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reconnect Groww" })).toBeTruthy();
});
