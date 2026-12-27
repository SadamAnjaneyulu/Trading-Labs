import { beforeEach, describe, expect, it, vi } from "vitest";

const kept: unknown[] = [], waited: Promise<unknown>[] = [];
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (p: Promise<unknown>) => { waited.push(p); } }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "u", email: "a@x.com" } }) }));
vi.mock("@/lib/admin", () => ({ isAdminEmail: () => true }));
vi.mock("@/lib/agentEnv", () => ({ agentEnv: () => ({}) }));
vi.mock("@/lib/agentTools", () => ({ makeToolRunner: () => null }));
vi.mock("@/lib/chats", () => ({
  startAnswer: async () => ({ ok: true, history: [], access: {}, turn: { until: new Date(), questionId: 7 } }),
  saveAnswer: async (_id: string, _turn: unknown, reply: unknown) => { kept.push(reply); return "saved"; },
  wasStopped: async () => false,
}));
vi.mock("@/lib/agent", () => ({
  cardReviewer: () => async () => [],
  runAgent: async (...a: unknown[]) => {
    const live = a[7] as { text: (d: string) => void; step: (s: object) => void } | undefined;
    const step = { tool: "list_market_data", args: {}, ok: true };
    live?.step(step);
    live?.text("Done.");
    return { ok: true, text: "Done.", providers: ["groq"], steps: [step] };
  },
}));

import { POST } from "@/app/api/assistant/route";

const ask = (extra: object) => POST(new Request("http://x/api/assistant", { method: "POST", body: JSON.stringify({ chatId: "11111111-1111-4111-8111-111111111111", question: "hi", ...extra }) }));

// These tests cover the older desk agent path; the engine agent has its own tests (engineAgent.test.ts).
beforeEach(() => { kept.length = 0; waited.length = 0; vi.stubEnv("AGENT_MODE", "desk"); });

describe("POST /api/assistant", () => {
  it("still answers in one piece when the page does not ask to stream", async () => {
    const res = await ask({});
    expect(await res.json()).toMatchObject({ ok: true, text: "Done.", saved: true, questionId: 7, steps: [{ tool: "list_market_data" }] });
  });

  it("sends each step and the words as lines, then closes with the reply", async () => {
    const res = await ask({ stream: true });
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(events.map((e) => e.type)).toEqual(["step", "text", "done"]);
    expect(events[2]).toMatchObject({ status: 200, reply: { ok: true, text: "Done.", saved: true, questionId: 7 } });
    expect(events[2].reply.steps).toBeUndefined();
  });

  it("saves the answer although the page stopped reading", async () => {
    const res = await ask({ stream: true });
    await res.body!.cancel();
    await Promise.all(waited);
    expect(waited).toHaveLength(1);
    expect(kept).toHaveLength(1);
  });
});
