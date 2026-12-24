// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  brokerStatus: vi.fn(), connectBroker: vi.fn(), disconnectBroker: vi.fn(), loadPortfolio: vi.fn(), saveBrokerKeys: vi.fn(), startBrokerLogin: vi.fn(),
}));
vi.mock("@/app/brokerActions", () => actions);
import { BrokerDesk } from "@/components/BrokerDesk";
import { BROKER_IDS, type BrokerId, type BrokerStatus } from "@/lib/brokers/types";

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const status = (id: BrokerId, over: Partial<BrokerStatus> = {}): BrokerStatus =>
  ({ id, saved: false, masked: "", account: "", loggedInUntil: null, hasSecret: false, ...over });
const all = (over: Partial<Record<BrokerId, Partial<BrokerStatus>>> = {}) => BROKER_IDS.map((id) => status(id, over[id]));
const redirects = Object.fromEntries(BROKER_IDS.map((id) => [id, `https://x.test/api/brokers/callback/${id}`])) as Record<BrokerId, string>;
const card = (name: string) => within(screen.getByRole("region", { name: `Connect ${name}` }));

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

it("only manages connections: a logged in broker shows how long it lasts and can be disconnected", async () => {
  const list = all({ dhan: { saved: true, loggedInUntil: "2026-12-23T04:00:00Z", account: "1100" } });
  actions.disconnectBroker.mockResolvedValue({ ok: true, data: all() });
  render(<BrokerDesk initial={list} redirects={redirects} justConnected="dhan" loginError={null} />);
  expect(card("Dhan").getByText(/Logged in until 23 Dec/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Portfolio" }).getAttribute("href")).toBe("/app/portfolio");
  expect(actions.loadPortfolio).not.toHaveBeenCalled();
  fireEvent.click(card("Dhan").getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(card("Dhan").getByText("Not connected")).toBeTruthy());
  expect(actions.disconnectBroker).toHaveBeenCalledWith("dhan");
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
