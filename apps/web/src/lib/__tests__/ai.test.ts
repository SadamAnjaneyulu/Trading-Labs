import { describe, expect, it } from "vitest";
import { runAgent, trimHistory, AI_SETTINGS, type ChatMessage, type ToolRunner } from "../ai";

type Msg = { content?: string | null; tool_calls?: unknown[] };
const reply = (message: Msg) => new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }), { status: 200 });
const q: ChatMessage[] = [{ role: "user", content: "hello" }];
const noTools: ToolRunner = async () => ({ forModel: "" });
const GROQ = { GROQ_API_KEY: "k" };

describe("trimHistory", () => {
  it("keeps the newest messages within the budget and starts with a user message", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "a".repeat(50) },
      { role: "assistant", content: "b".repeat(50) },
      { role: "user", content: "c".repeat(50) },
    ];
    expect(trimHistory(msgs, 120, 12).map((m) => m.content[0])).toEqual(["c"]);
  });

  it("cuts a single huge question instead of dropping it", () => {
    const t = trimHistory([{ role: "user", content: "x".repeat(500) }], 100, 12);
    expect(t).toHaveLength(1);
    expect(t[0].content).toHaveLength(100);
  });
});

describe("runAgent", () => {
  it("calls Groq with the pinned model, settings and tools", async () => {
    let body: Record<string, unknown> = {};
    let url = "";
    const f = (async (u: string, init: RequestInit) => {
      url = u;
      body = JSON.parse(String(init.body));
      return reply({ content: "hi" });
    }) as unknown as typeof fetch;
    const r = await runAgent(q, GROQ, noTools, f);
    expect(r).toMatchObject({ ok: true, text: "hi", providers: ["groq"] });
    expect(url).toContain("api.groq.com");
    expect(body.model).toBe(AI_SETTINGS.groqModel);
    expect(body.temperature).toBe(AI_SETTINGS.temperature);
    expect(Array.isArray(body.tools)).toBe(true);
    expect((body.messages as { role: string }[])[0].role).toBe("system");
  });

  it("runs a requested tool and feeds the result back before answering", async () => {
    const seen: unknown[] = [];
    let calls = 0;
    const f = (async (_u: string, init: RequestInit) => {
      calls++;
      if (calls === 1)
        return reply({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "list_market_data", arguments: "{}" } }] });
      seen.push(JSON.parse(String(init.body)).messages.at(-1));
      return reply({ content: "The lake is empty." });
    }) as unknown as typeof fetch;
    const tools: ToolRunner = async (name) => ({ forModel: `ran ${name}`, forUser: { n: 0 } });
    const r = await runAgent(q, GROQ, tools, f);
    expect(r.ok && r.text).toBe("The lake is empty.");
    expect(r.steps).toEqual([{ tool: "list_market_data", args: {}, ok: true, result: { n: 0 } }]);
    expect(seen[0]).toEqual({ role: "tool", tool_call_id: "c1", content: "ran list_market_data" });
  });

  it("reports a failing tool to the model instead of crashing", async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      return calls === 1
        ? reply({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "run_backtest", arguments: "{bad" } }] })
        : reply({ content: "I could not run it." });
    }) as unknown as typeof fetch;
    const r = await runAgent(q, GROQ, noTools, f);
    expect(r.ok).toBe(true);
    expect(r.steps[0]).toMatchObject({ tool: "run_backtest", ok: false });
  });

  it("falls back to Cloudflare when Groq hits its limit", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => {
      urls.push(u);
      return u.includes("groq") ? new Response("{}", { status: 429 }) : reply({ content: "backup" });
    }) as unknown as typeof fetch;
    const r = await runAgent(q, { ...GROQ, CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "t" }, noTools, f);
    expect(r).toMatchObject({ ok: true, text: "backup", providers: ["cloudflare"] });
    expect(urls[1]).toContain("/accounts/acc/ai/v1/chat/completions");
  });

  it("explains the failure when nothing answers", async () => {
    const f = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    const r = await runAgent(q, GROQ, noTools, f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("free limit reached");
  });

  it("stops after the step limit and answers without tools", async () => {
    let calls = 0;
    let lastBody: Record<string, unknown> = {};
    const f = (async (_u: string, init: RequestInit) => {
      calls++;
      lastBody = JSON.parse(String(init.body));
      return calls < AI_SETTINGS.maxSteps
        ? reply({ content: "", tool_calls: [{ id: `c${calls}`, type: "function", function: { name: "list_instruments", arguments: "{}" } }] })
        : reply({ content: "done" });
    }) as unknown as typeof fetch;
    const r = await runAgent(q, GROQ, async () => ({ forModel: "[]" }), f);
    expect(calls).toBe(AI_SETTINGS.maxSteps);
    expect(lastBody.tools).toBeUndefined();
    expect(r.ok && r.text).toBe("done");
  });
});
