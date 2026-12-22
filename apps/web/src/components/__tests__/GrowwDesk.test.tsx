// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GrowwStatus } from "@/lib/growwTypes";
import { GrowwDesk } from "../GrowwDesk";

const { connectGroww, growwStatus, disconnectGroww, resumeGroww } = vi.hoisted(() => ({
  connectGroww: vi.fn(),
  growwStatus: vi.fn(),
  disconnectGroww: vi.fn(),
  resumeGroww: vi.fn(),
}));
vi.mock("@/app/growwActions", () => ({ connectGroww, growwStatus, disconnectGroww, resumeGroww }));

const disconnected: GrowwStatus = { storage: true, secure: true, connection: null };
const connection = {
  masked: "••••4829",
  depth: "NSE:RELIANCE",
  underlying: "NSE:BANKNIFTY",
  loginUntil: "2027-01-06T00:30:00.000Z",
  state: "running",
  message: "Collector is running.",
  lastSample: "2027-01-05T09:01:00.000Z",
  lastArchive: "2027-01-05T09:00:00.000Z",
  next: "2027-01-05T09:01:15.000Z",
  pending: 2,
} satisfies NonNullable<GrowwStatus["connection"]>;
const running = { ...disconnected, connection };
const success = (data: GrowwStatus) => ({ ok: true, data });

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("Groww recording", () => {
  it("defaults IV to NIFTY, clears the key and secret on submit, and shows the masked connection", async () => {
    connectGroww.mockResolvedValue(success(running));
    render(<GrowwDesk initialStatus={disconnected} />);
    const token = screen.getByLabelText<HTMLInputElement>("Groww API secret");
    const underlying = screen.getByLabelText<HTMLSelectElement>("Options IV underlying");
    expect(underlying.value).toBe("NSE:NIFTY");
    expect(token.type).toBe("password");
    expect(token.name).toBe("");
    fireEvent.change(screen.getByLabelText("Groww API key"), { target: { value: "1234829" } });
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.change(screen.getByLabelText(/Market depth instrument/), { target: { value: " nse:reliance " } });
    fireEvent.change(underlying, { target: { value: "NSE:BANKNIFTY" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Groww" }));
    expect(token.value).toBe("");
    expect(screen.getByLabelText<HTMLInputElement>("Groww API key").value).toBe("");
    expect(connectGroww).toHaveBeenCalledWith({
      secret: "temporary-credential", apiKey: "1234829", depth: "NSE:RELIANCE", underlying: "NSE:BANKNIFTY",
    });
    expect(await screen.findByText("••••4829")).toBeTruthy();
    expect(screen.getByText("NSE:BANKNIFTY · CE and PE")).toBeTruthy();
    expect(screen.getByText("Last successful storage upload").nextElementSibling?.querySelector("time")?.dateTime).toBe(connection.lastArchive);
    expect(screen.getByRole("link", { name: "IV chart" }).getAttribute("href")).toBe("/app/markets/past?show=iv&live=1");
    expect(screen.getByRole("link", { name: "Depth chart" }).getAttribute("href")).toBe("/app/markets/past?show=book&live=1");
    expect(screen.getByRole("link", { name: "Replay IV archive" }).getAttribute("href")).toBe("/app/markets/past?show=iv");
  });

  it("supports a custom IV feed and clears the token even if connecting fails", async () => {
    connectGroww.mockResolvedValue({ ok: false, error: "Groww refused the login." });
    render(<GrowwDesk initialStatus={disconnected} />);
    fireEvent.change(screen.getByLabelText("Groww API key"), { target: { value: "1234829" } });
    const token = screen.getByLabelText<HTMLInputElement>("Groww API secret");
    fireEvent.change(token, { target: { value: "expired-credential" } });
    fireEvent.change(screen.getByLabelText("Options IV underlying"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Underlying symbol"), { target: { value: "nse:tcs" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Groww" }));
    expect(token.value).toBe("");
    expect(connectGroww).toHaveBeenCalledWith({ secret: "expired-credential", apiKey: "1234829", depth: null, underlying: "NSE:TCS" });
    expect((await screen.findByRole("alert")).textContent).toContain("Groww refused the login.");
  });

  it("requires one feed and accepts a depth-only connection", async () => {
    connectGroww.mockResolvedValue(success({ ...running, connection: { ...connection, underlying: null } }));
    render(<GrowwDesk initialStatus={disconnected} />);
    fireEvent.change(screen.getByLabelText("Groww API key"), { target: { value: "1234829" } });
    const token = screen.getByLabelText<HTMLInputElement>("Groww API secret");
    fireEvent.change(screen.getByLabelText("Options IV underlying"), { target: { value: "" } });
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Groww" }));
    expect(screen.getByRole("alert").textContent).toContain("Choose at least one");
    expect(connectGroww).not.toHaveBeenCalled();
    expect(token.value).toBe("");
    fireEvent.change(screen.getByLabelText("Groww API key"), { target: { value: "1234829" } });
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.change(screen.getByLabelText(/Market depth instrument/), { target: { value: "NSE:RELIANCE" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Groww" }));
    await screen.findByText("••••4829");
    expect(connectGroww).toHaveBeenCalledWith({
      secret: "temporary-credential", apiKey: "1234829", depth: "NSE:RELIANCE", underlying: null,
    });
  });

  it("shows recording failures and lets the user resume or disconnect", async () => {
    resumeGroww.mockResolvedValue(success(running));
    disconnectGroww.mockResolvedValue(success(disconnected));
    render(<GrowwDesk initialStatus={{
      ...disconnected,
      connection: { ...connection, state: "error", message: "The last storage upload failed." },
    }} />);
    expect(screen.getByText("Recording error")).toBeTruthy();
    expect(screen.getByText("The last storage upload failed.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume recording" }));
    await waitFor(() => expect(screen.getByText("Recording")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    expect(screen.queryByText("••••4829")).toBeNull();
  });

  it("polls while connected and stops polling after disconnect", async () => {
    vi.useFakeTimers();
    growwStatus.mockResolvedValue(success({ ...running, connection: { ...connection, message: "Sample written to storage." } }));
    disconnectGroww.mockResolvedValue(success(disconnected));
    render(<GrowwDesk initialStatus={running} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(growwStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Sample written to storage.")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Disconnect" })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(growwStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Disconnected")).toBeTruthy();
  });

  it("disables connecting when storage or credential encryption is unavailable", () => {
    render(<GrowwDesk initialStatus={{ ...disconnected, storage: false, secure: false }} />);
    expect(screen.getByText(/Hugging Face storage needs to be configured/)).toBeTruthy();
    expect(screen.getByText(/Server credential encryption needs to be configured/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Groww" }).closest("fieldset")?.disabled).toBe(true);
  });
});
