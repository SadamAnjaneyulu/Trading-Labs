// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DhanStatus } from "@/lib/dhanTypes";
import { DhanDesk } from "../DhanDesk";

const { connectDhan, dhanStatus, disconnectDhan, resumeDhan } = vi.hoisted(() => ({
  connectDhan: vi.fn(),
  dhanStatus: vi.fn(),
  disconnectDhan: vi.fn(),
  resumeDhan: vi.fn(),
}));
vi.mock("@/app/dhanActions", () => ({ connectDhan, dhanStatus, disconnectDhan, resumeDhan }));

const disconnected: DhanStatus = { storage: true, secure: true, connection: null };
const connection = {
  masked: "••••4829",
  depth: "NSE_EQ:14366",
  underlying: "IDX_I:25",
  expiresAt: "2027-01-06T10:00:00.000Z",
  state: "running",
  message: "Collector is running.",
  lastSample: "2027-01-05T09:01:00.000Z",
  lastArchive: "2027-01-05T09:00:00.000Z",
  next: "2027-01-05T09:01:15.000Z",
  pending: 2,
} satisfies NonNullable<DhanStatus["connection"]>;
const running = { ...disconnected, connection };
const success = (data: DhanStatus) => ({ ok: true, data });

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("Dhan recording", () => {
  it("defaults IV to NIFTY, clears the token on submit, and shows the masked connection", async () => {
    connectDhan.mockResolvedValue(success(running));
    render(<DhanDesk initialStatus={disconnected} />);
    const token = screen.getByLabelText<HTMLInputElement>("Dhan access token");
    const underlying = screen.getByLabelText<HTMLSelectElement>("Options IV underlying");
    expect(underlying.value).toBe("IDX_I:13");
    expect(token.type).toBe("password");
    expect(token.name).toBe("");
    fireEvent.change(screen.getByLabelText("Dhan client ID"), { target: { value: "1234829" } });
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.change(screen.getByLabelText(/Market depth instrument/), { target: { value: " nse_eq:14366 " } });
    fireEvent.change(underlying, { target: { value: "IDX_I:25" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Dhan" }));
    expect(token.value).toBe("");
    expect(connectDhan).toHaveBeenCalledWith({
      token: "temporary-credential", clientId: "1234829", depth: "NSE_EQ:14366", underlying: "IDX_I:25",
    });
    expect(await screen.findByText("••••4829")).toBeTruthy();
    expect(screen.getByText("IDX_I:25 · CE and PE")).toBeTruthy();
    expect(screen.getByText("Last successful storage upload").nextElementSibling?.querySelector("time")?.dateTime).toBe(connection.lastArchive);
    expect(screen.getByRole("link", { name: "IV chart" }).getAttribute("href")).toBe("/app/charts?kind=iv");
    expect(screen.getByRole("link", { name: "Depth chart" }).getAttribute("href")).toBe("/app/charts?kind=depth");
    expect(screen.getByRole("link", { name: "Replay IV archive" }).getAttribute("href")).toBe("/app/charts?kind=iv&history=1");
  });

  it("supports a custom IV feed and clears the token even if connecting fails", async () => {
    connectDhan.mockResolvedValue({ ok: false, error: "Dhan rejected the access token." });
    render(<DhanDesk initialStatus={disconnected} />);
    fireEvent.change(screen.getByLabelText("Dhan client ID"), { target: { value: "1234829" } });
    const token = screen.getByLabelText<HTMLInputElement>("Dhan access token");
    fireEvent.change(token, { target: { value: "expired-credential" } });
    fireEvent.change(screen.getByLabelText("Options IV underlying"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Custom underlying ID"), { target: { value: "idx_i:99" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Dhan" }));
    expect(token.value).toBe("");
    expect(connectDhan).toHaveBeenCalledWith({ token: "expired-credential", clientId: "1234829", depth: null, underlying: "IDX_I:99" });
    expect((await screen.findByRole("alert")).textContent).toContain("Dhan rejected the access token.");
  });

  it("requires one feed and accepts a depth-only connection", async () => {
    connectDhan.mockResolvedValue(success({ ...running, connection: { ...connection, underlying: null } }));
    render(<DhanDesk initialStatus={disconnected} />);
    fireEvent.change(screen.getByLabelText("Dhan client ID"), { target: { value: "1234829" } });
    const token = screen.getByLabelText<HTMLInputElement>("Dhan access token");
    fireEvent.change(screen.getByLabelText("Options IV underlying"), { target: { value: "" } });
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Dhan" }));
    expect(screen.getByRole("alert").textContent).toContain("Choose at least one");
    expect(connectDhan).not.toHaveBeenCalled();
    expect(token.value).toBe("");
    fireEvent.change(token, { target: { value: "temporary-credential" } });
    fireEvent.change(screen.getByLabelText(/Market depth instrument/), { target: { value: "NSE_EQ:14366" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect Dhan" }));
    await screen.findByText("••••4829");
    expect(connectDhan).toHaveBeenCalledWith({
      token: "temporary-credential", clientId: "1234829", depth: "NSE_EQ:14366", underlying: null,
    });
  });

  it("shows recording failures and lets the user resume or disconnect", async () => {
    resumeDhan.mockResolvedValue(success(running));
    disconnectDhan.mockResolvedValue(success(disconnected));
    render(<DhanDesk initialStatus={{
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
    dhanStatus.mockResolvedValue(success({ ...running, connection: { ...connection, message: "Sample written to storage." } }));
    disconnectDhan.mockResolvedValue(success(disconnected));
    render(<DhanDesk initialStatus={running} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(dhanStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Sample written to storage.")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Disconnect" })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(dhanStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Disconnected")).toBeTruthy();
  });

  it("disables connecting when storage or credential encryption is unavailable", () => {
    render(<DhanDesk initialStatus={{ ...disconnected, storage: false, secure: false }} />);
    expect(screen.getByText(/Hugging Face storage needs to be configured/)).toBeTruthy();
    expect(screen.getByText(/Server credential encryption needs to be configured/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Dhan" }).closest("fieldset")?.disabled).toBe(true);
  });
});
