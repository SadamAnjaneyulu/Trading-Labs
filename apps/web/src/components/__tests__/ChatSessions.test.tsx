// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/app/assistant" }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { AgentChatProvider } from "../AgentChat";
import { AssistantClient } from "../AssistantClient";

const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
const old = { id: "11111111-1111-4111-8111-111111111111", title: "Gap fade on SENSEX", updatedAt: "2026-12-20T05:00:00Z", busy: false };
type Ask = { body: { chatId: string; question: string }; answer: (r: Response | Error) => void };
let asks: Ask[], saved: Record<string, unknown>, listed: (typeof old)[];

beforeEach(() => {
  asks = []; saved = {}; listed = [old];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("/api/chats?")) return Promise.resolve(json({ chats: listed, more: false }));
    if (url.startsWith("/api/chats/")) { const c = saved[url.split("/")[3]]; return Promise.resolve(c ? json(c) : json({}, 404)); }
    return new Promise<Response>((ok, no) => asks.push({ body: JSON.parse(String(init?.body)), answer: (r) => (r instanceof Error ? no(r) : ok(r)) }));
  }));
  window.history.replaceState(null, "", "/app/assistant");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const start = () => render(<AgentChatProvider><AssistantClient ready /></AgentChatProvider>);
const list = () => within(screen.getByRole("navigation", { name: "Chats" }));
const say = (q: string) => {
  fireEvent.change(screen.getByLabelText("Message to the research agent"), { target: { value: q } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
};

describe("saved chats", () => {
  it("tests two ideas at the same time, each in its own chat", async () => {
    start();
    await list().findByText(old.title);
    say("Test idea A");
    fireEvent.click(list().getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("Test idea A", { selector: "div" })).toBeNull();
    say("Test idea B");
    expect(asks.map((a) => a.body.question)).toEqual(["Test idea A", "Test idea B"]);
    expect(asks[0].body.chatId).not.toBe(asks[1].body.chatId);
    expect(list().getAllByText("Working")).toHaveLength(2);

    listed = asks.map((a) => ({ id: a.body.chatId, title: a.body.question, updatedAt: old.updatedAt, busy: false })).concat(old);
    asks[0].answer(json({ ok: true, text: "A failed at step 1.", steps: [], saved: true }));
    expect(await list().findByText("New answer")).toBeTruthy();
    expect(screen.queryByText("A failed at step 1.")).toBeNull();
    expect(screen.getByText(/Working on it/)).toBeTruthy();
    fireEvent.click(list().getByRole("button", { name: /Test idea A/ }));
    expect(screen.getByText("A failed at step 1.")).toBeTruthy();
    expect(list().queryByText("New answer")).toBeNull();
    expect(window.location.search).toBe(`?chat=${asks[0].body.chatId}`);
  });

  it("opens a past chat from its address, with the question it never answered", async () => {
    saved[old.id] = { ...old, more: false, messages: [{ id: 1, role: "user", content: "Fade the gap" }] };
    window.history.replaceState(null, "", `/app/assistant?chat=${old.id}`);
    start();
    expect(await screen.findByText("Fade the gap")).toBeTruthy();
    expect(screen.getByText(/No answer arrived/)).toBeTruthy();
    expect(window.location.search).toBe(`?chat=${old.id}`);
  });

  it("finds the saved answer when the connection drops in the middle", async () => {
    start();
    say("Test idea A");
    const id = asks[0].body.chatId;
    saved[id] = { ...old, id, more: false, messages: [{ id: 1, role: "user", content: "Test idea A" }, { id: 2, role: "assistant", content: "Saved while you were away." }] };
    asks[0].answer(new Error("network"));
    expect(await screen.findByText("Saved while you were away.")).toBeTruthy();
  });

  it("fetches the saved answer on opening the chat again, after it gave up while offline", async () => {
    start();
    say("Test idea A");
    const id = asks[0].body.chatId;
    await list().findByText(old.title);
    listed = [{ ...old, id, title: "Test idea A" }];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const online = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.startsWith("/api/chats/") ? Promise.reject(new Error("offline")) : online(url))));
    asks[0].answer(new Error("network"));
    await vi.advanceTimersByTimeAsync(25_000);
    vi.useRealTimers();
    expect(await screen.findByText(/open this chat again/)).toBeTruthy();
    vi.stubGlobal("fetch", online);
    saved[id] = { ...old, id, more: false, messages: [{ id: 1, role: "user", content: "Test idea A" }, { id: 2, role: "assistant", content: "Saved while offline." }] };
    fireEvent.click(await list().findByRole("button", { name: /Test idea A/ }));
    expect(await screen.findByText("Saved while offline.")).toBeTruthy();
    expect(screen.queryByText(/open this chat again/)).toBeNull();
  });

  it("gives the question back when it never reached the app", async () => {
    saved[old.id] = { ...old, more: false, messages: [{ id: 1, role: "user", content: "Fade the gap" }, { id: 2, role: "assistant", content: "It failed." }] };
    start();
    fireEvent.click(await list().findByRole("button", { name: /Gap fade/ }));
    await screen.findByText("It failed.");
    say("And on NIFTY?");
    asks[0].answer(new Error("network"));
    expect(await screen.findByText(/did not reach the app/)).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>("Message to the research agent").value).toBe("And on NIFTY?"));
  });

  it("deletes a chat only after the user says so, and says its tests still count", async () => {
    const gone: string[] = [];
    saved[old.id] = { ...old, more: false, messages: [{ id: 1, role: "user", content: "Fade the gap" }, { id: 2, role: "assistant", content: "It failed." }] };
    const online = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (init?.method !== "DELETE") return online(url, init);
      gone.push(url);
      listed = [];
      return Promise.resolve(json({ ok: true }));
    }));
    start();
    fireEvent.click(await list().findByRole("button", { name: /Gap fade/ }));
    await screen.findByText("It failed.");
    fireEvent.click(list().getByRole("button", { name: "Delete this chat" }));
    expect(list().getByText(/still count as tries/)).toBeTruthy();
    fireEvent.click(list().getByRole("button", { name: "Keep" }));
    expect(gone).toEqual([]);
    fireEvent.click(list().getByRole("button", { name: "Delete this chat" }));
    fireEvent.click(list().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(list().queryByText(old.title)).toBeNull());
    expect(gone).toEqual([`/api/chats/${old.id}`]);
    expect(screen.queryByText("It failed.")).toBeNull();
  });

  it("takes a deleted chat off the list at once, and brings it back if it could not be deleted", async () => {
    let answer: (r: Response) => void = () => {};
    const online = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => (init?.method === "DELETE" ? new Promise<Response>((ok) => { answer = ok; }) : online(url, init))));
    start();
    await list().findByText(old.title);
    const item = () => list().getByText(old.title).closest("li")!;
    fireEvent.click(list().getByRole("button", { name: "Delete this chat" }));
    fireEvent.click(list().getByRole("button", { name: "Delete" }));
    expect(item().hidden).toBe(true);
    answer(json({}, 500));
    await waitFor(() => expect(item().hidden).toBe(false));
    expect(within(item()).getByText(/could not be deleted/)).toBeTruthy();
  });
});
