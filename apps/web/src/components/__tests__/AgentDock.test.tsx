// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import validate from "./fixtures/validate.json";
import profile from "./fixtures/profile.json";

let path = "/app/strategies";
vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => path }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

import { AgentChatProvider } from "../AgentChat";
import { AgentButton, AgentDock } from "../AgentDock";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reply = {
  ok: true, text: "One time slot passes the false discovery rate and kept its sign out of sample.", providers: ["groq"],
  steps: [
    { tool: "list_market_data", args: {}, ok: true, result: [] },
    { tool: "time_of_day_profile", args: {}, ok: true, result: profile },
    { tool: "validate_strategy", args: {}, ok: true, result: { ...validate, oos_looks_before: 2 } },
    { tool: "run_python_strategy", args: {}, ok: false, error: "The Python sandbox could not start." },
  ],
};

describe("docked research agent", () => {
  it("opens beside the page, sends the page name, and draws every result", async () => {
    const fetchMock = vi.fn(async (_u: string, init: RequestInit) => new Response(JSON.stringify(reply), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AgentChatProvider><AgentButton /><AgentDock /></AgentChatProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Open the research agent" }));
    const panel = screen.getByRole("complementary", { name: "Agent" });
    fireEvent.change(within(panel).getByLabelText("Message to the research agent"), { target: { value: "Is there a 15 minute bias on MNQ?" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(within(panel).getByText(/One time slot passes/)).toBeTruthy());
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.page).toBe("strategy registry");
    expect(body.question).toBe("Is there a 15 minute bias on MNQ?");
    // The tables and charts are fetched apart from the page, so they follow the words.
    await waitFor(() => expect(within(panel).getByText(/Every bucket/)).toBeTruthy());
    // Time profile: one bar per bucket, the table, the out of sample check.
    expect(panel.querySelectorAll("svg[role=img] rect").length).toBe(profile.buckets.length);
    expect(within(panel).getByText(/Every bucket/)).toBeTruthy();
    // Validation: in and out of sample, overfitting checks, contamination warning, the optional sections.
    expect(within(panel).getAllByText("In sample").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("Out of sample").length).toBeGreaterThan(0);
    expect(within(panel).getByText("Probability of overfitting (PBO)")).toBeTruthy();
    expect(within(panel).getAllByText(/Contaminated out of sample/).length).toBeGreaterThan(0);
    expect(within(panel).getByText(/Walk forward folds/)).toBeTruthy();
    expect(within(panel).getByText(/Cost stress/)).toBeTruthy();
    expect(within(panel).getByText(/Monte Carlo on in sample trades/)).toBeTruthy();
    expect(within(panel).getByText(/Regimes:/)).toBeTruthy();
    expect(within(panel).getByText(/The Python sandbox could not start/)).toBeTruthy();
    // Closing keeps the conversation.
    fireEvent.click(within(panel).getByRole("button", { name: "Close the research agent" }));
    expect(screen.getByRole("button", { name: "Open the research agent" }).textContent).toContain("Back to the agent");
  });

  it("stays out of the way on the full agent page", () => {
    path = "/app/assistant";
    render(<AgentChatProvider><AgentButton /><AgentDock /></AgentChatProvider>);
    expect(screen.queryByRole("button", { name: "Open the research agent" })).toBeNull();
    path = "/app/strategies";
  });
});
