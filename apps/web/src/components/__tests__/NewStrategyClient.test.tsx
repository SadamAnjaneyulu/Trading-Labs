// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AgentChatProvider, ChatThread } from "../AgentChat";
import { AgentDock } from "../AgentDock";
import { NewStrategyClient } from "../NewStrategyClient";

const { saveStrategy, replace, log } = vi.hoisted(() => ({ saveStrategy: vi.fn(), replace: vi.fn(), log: vi.fn() }));
let path = "/app/strategies/new";
vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ replace }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, onNavigate }: { href: string; children: React.ReactNode; onNavigate?: () => void }) => (
    <a href={href} onClick={(e) => { e.preventDefault(); onNavigate?.(); }}>{children}</a>
  ),
}));
vi.mock("@/app/actions", () => ({ saveStrategy, deleteStrategy: vi.fn() }));
vi.mock("../Output", () => ({ useOutput: () => ({ log }) }));

const idea = "Backtest an MNQ 5-minute opening range breakout in 2023–2025, in sample through 2024.";
const agentReply = () => new Response(JSON.stringify({ ok: true, text: "The requested data is available.", steps: [] }));

afterEach(() => {
  cleanup();
  path = "/app/strategies/new";
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("strategy ideas", () => {
  it("loads an editable example and sends the user's request before any strategy is saved", async () => {
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => agentReply());
    vi.stubGlobal("fetch", fetchMock);
    saveStrategy.mockResolvedValue({ ok: true, data: { id: "saved-id" } });
    render(<AgentChatProvider><NewStrategyClient agent="ready" /><AgentDock /></AgentChatProvider>);
    expect(screen.queryByRole("button", { name: "Open the research agent" })).toBeNull();
    const composer = screen.getByLabelText<HTMLTextAreaElement>("Message to the research agent");
    fireEvent.click(screen.getByRole("button", { name: "Load example" }));
    expect(composer.value).toContain("hold out 2025");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: idea } });
    fireEvent.click(screen.getByRole("button", { name: "Ask the agent" }));
    expect(await screen.findByText("The requested data is available.")).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      page: "new strategy",
      messages: [{ role: "user", content: idea }],
    });

    fireEvent.click(screen.getByRole("button", { name: "Save as strategy" }));
    const review = within(screen.getByRole("form", { name: "Save strategy idea" }));
    expect(review.getByLabelText<HTMLTextAreaElement>("Idea notes").value).toBe(idea);
    expect(saveStrategy).not.toHaveBeenCalled();
    fireEvent.change(review.getByLabelText("Strategy name"), { target: { value: "MNQ opening range breakout" } });
    fireEvent.change(review.getByLabelText("Market"), { target: { value: "US futures prop" } });
    fireEvent.click(review.getByRole("button", { name: "Save idea" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/app/strategies/saved-id?created=1"));
    expect(saveStrategy).toHaveBeenCalledWith({
      name: "MNQ opening range breakout", market: "US futures prop", notes: idea,
      stage: "idea", backtest: {}, forward: {}, validation: {},
    });
    expect(screen.queryByRole("form", { name: "Save strategy idea" })).toBeNull();
    expect(screen.getByText("The requested data is available.")).toBeTruthy();
  });

  it("carries a message from the full agent to the strategy page with its conversation", async () => {
    path = "/app/assistant";
    vi.stubGlobal("fetch", vi.fn(async () => agentReply()));
    const { rerender } = render(<AgentChatProvider><ChatThread /></AgentChatProvider>);
    fireEvent.change(screen.getByLabelText("Message to the research agent"), { target: { value: idea } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("The requested data is available.")).toBeTruthy();
    const saveLink = screen.getByRole("link", { name: "Save as strategy" });
    expect(saveLink.getAttribute("href")).toBe("/app/strategies/new");
    fireEvent.click(saveLink);
    path = "/app/strategies/new";
    rerender(<AgentChatProvider><NewStrategyClient agent="ready" /></AgentChatProvider>);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Idea notes").value).toBe(idea);
    expect(screen.getByText("The requested data is available.")).toBeTruthy();
  });

  it("opens the manual form when agent access is unavailable", () => {
    render(<AgentChatProvider><NewStrategyClient agent="restricted" /></AgentChatProvider>);
    expect(screen.queryByLabelText("Message to the research agent")).toBeNull();
    expect(screen.getByText("Enter strategy manually").closest("details")?.open).toBe(true);
    expect(screen.getByRole("button", { name: "Create strategy" })).toBeTruthy();
  });
});
