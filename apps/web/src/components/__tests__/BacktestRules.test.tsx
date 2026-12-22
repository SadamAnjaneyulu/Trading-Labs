// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { saveStrategy, replace } = vi.hoisted(() => ({ saveStrategy: vi.fn(), replace: vi.fn() }));
vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/app/strategies/s1", useRouter: () => ({ replace, refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("@/app/actions", () => ({ saveStrategy, deleteStrategy: vi.fn() }));
vi.mock("../Output", () => ({ useOutput: () => ({ log: vi.fn() }) }));

import { AgentChatProvider } from "../AgentChat";
import { StrategyForm } from "../StrategyForm";

const base = { name: "BTCUSD Intraday Bias", market: "Crypto" as const, stage: "idea" as const, backtest: {}, forward: {}, validation: {} };
const asked = (f: ReturnType<typeof vi.fn>) => JSON.parse(String((f.mock.calls[0] as [string, RequestInit])[1].body)).messages[0].content as string;
const show = (init: object) => {
  const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, text: "ok", steps: [] })));
  vi.stubGlobal("fetch", f);
  render(<AgentChatProvider><StrategyForm agent init={{ ...base, ...init }} /></AgentChatProvider>);
  return f;
};

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe("backtest button on a strategy", () => {
  it("works for an idea saved from the chat, which has only notes", async () => {
    const f = show({ id: "s1", notes: "Take 5 minute returns for the past year and look for any bias." });
    fireEvent.click(screen.getByRole("button", { name: "Backtest this idea" }));
    await waitFor(() => expect(f).toHaveBeenCalledOnce());
    expect(asked(f)).toContain("Take 5 minute returns for the past year");
    expect(asked(f)).toContain("run that study now");
    expect(saveStrategy).not.toHaveBeenCalled();
  });

  it("saves rules typed by hand on a new strategy, then sends exactly what is on screen", async () => {
    saveStrategy.mockResolvedValue({ ok: true, data: { id: "new1" } });
    const f = show({ name: "" });
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Backtest these rules" });
    expect(button.disabled).toBe(true);
    expect(screen.getByText("Write rules, a hypothesis or notes first")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Exact rules/), { target: { value: "Buy the 09:30 break, stop 1%." } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(saveStrategy).not.toHaveBeenCalled(); // no name yet, so the form asks for it
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Nifty break" } });
    fireEvent.click(button);
    await waitFor(() => expect(f).toHaveBeenCalledOnce());
    expect(saveStrategy.mock.calls[0][0]).toMatchObject({ name: "Nifty break", rules: "Buy the 09:30 break, stop 1%." });
    expect(replace).toHaveBeenCalledWith("/app/strategies/new1?created=1");
    expect(asked(f)).toContain("Rules:\nBuy the 09:30 break, stop 1%.");
  });

  it("does not send a request when the edit could not be saved", async () => {
    saveStrategy.mockResolvedValue({ ok: false, error: "Not allowed" });
    const f = show({ id: "s1", rules: "Buy the open." });
    fireEvent.change(screen.getByLabelText(/Exact rules/), { target: { value: "Buy the close." } });
    fireEvent.click(screen.getByRole("button", { name: "Backtest these rules" }));
    expect(await screen.findByText("Not allowed")).toBeTruthy();
    expect(f).not.toHaveBeenCalled();
  });
});
