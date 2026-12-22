// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/app/assistant" }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { AgentChatProvider } from "../AgentChat";
import { AssistantClient } from "../AssistantClient";

const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
let line: (event: object) => void, hangUp: () => void, sent: { stream?: boolean; chatId: string }, saved: unknown;

beforeEach(() => {
  saved = undefined;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("/api/chats?")) return Promise.resolve(json({ chats: [], more: false }));
    if (url.endsWith("/stop")) return Promise.resolve(json({ stopped: true }));
    if (url.startsWith("/api/chats/")) return Promise.resolve(saved ? json(saved) : json({}, 404));
    sent = JSON.parse(String(init?.body));
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        line = (e) => c.enqueue(new TextEncoder().encode(JSON.stringify(e) + "\n"));
        hangUp = () => c.close();
      },
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
  }));
  window.history.replaceState(null, "", "/app/assistant");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ask = async (q: string) => {
  render(<AgentChatProvider><AssistantClient ready /></AgentChatProvider>);
  fireEvent.change(screen.getByLabelText("Message to the research agent"), { target: { value: q } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await vi.waitFor(() => expect(sent).toBeTruthy());
};
const step = { tool: "list_market_data", args: {}, ok: true };

describe("an answer as it is written", () => {
  it("shows the words and finished steps before the answer ends, still marked as untested", async () => {
    await ask("What data is there?");
    expect(sent.stream).toBe(true);
    line({ type: "text", delta: "Let me look." });
    expect(await screen.findByText("Let me look.")).toBeTruthy();
    expect(screen.getByText(/No test was run/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy answer" })).toBeNull();

    line({ type: "reset" });
    line({ type: "step", step });
    expect(await screen.findByText("Read the market data list")).toBeTruthy();
    expect(screen.queryByText("Let me look.")).toBeNull();

    line({ type: "text", delta: "NIFTY " });
    line({ type: "text", delta: "and SENSEX." });
    line({ type: "done", status: 200, reply: { ok: true, text: "NIFTY and SENSEX.", providers: ["groq"], saved: true, questionId: 4 } });
    expect(await screen.findByRole("button", { name: "Copy answer" })).toBeTruthy();
    expect(screen.getByText("NIFTY and SENSEX.")).toBeTruthy();
    expect(screen.getByText("Read the market data list")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("drops the words on Stop and ignores what still arrives", async () => {
    await ask("Test a gap fade");
    line({ type: "text", delta: "Half an ans" });
    expect(await screen.findByText("Half an ans")).toBeTruthy();
    saved = { id: sent.chatId, title: "Test a gap fade", busy: false, more: false, messages: [{ id: 1, role: "user", content: "Test a gap fade" }, { id: 2, role: "assistant", content: "Stopped at your request." }] };
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stopped at your request.")).toBeTruthy();
    line({ type: "text", delta: "wer that came late" });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByText(/came late/)).toBeNull();
    expect(screen.getByText("Stopped at your request.")).toBeTruthy();
  });

  it("reads the saved chat when the line is cut before the end", async () => {
    await ask("Test a gap fade");
    saved = { id: sent.chatId, title: "Test a gap fade", busy: false, more: false, messages: [{ id: 1, role: "user", content: "Test a gap fade" }, { id: 2, role: "assistant", content: "The whole saved answer." }] };
    line({ type: "text", delta: "The whole" });
    hangUp();
    expect(await screen.findByText("The whole saved answer.")).toBeTruthy();
  });
});
