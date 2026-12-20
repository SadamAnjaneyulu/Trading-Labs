import { describe, expect, it } from "vitest";
import { askAssistant, trimHistory, AI_SETTINGS, type ChatMessage } from "../ai";

const ok = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: "stop" }] }), { status: 200 });
const q: ChatMessage[] = [{ role: "user", content: "hello" }];

describe("trimHistory", () => {
  it("keeps the newest messages within the budget and starts with a user message", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "a".repeat(50) },
      { role: "assistant", content: "b".repeat(50) },
      { role: "user", content: "c".repeat(50) },
    ];
    const t = trimHistory(msgs, 120, 12);
    expect(t.map((m) => m.content[0])).toEqual(["c"]);
  });

  it("cuts a single huge question instead of dropping it", () => {
    const t = trimHistory([{ role: "user", content: "x".repeat(500) }], 100, 12);
    expect(t).toHaveLength(1);
    expect(t[0].content).toHaveLength(100);
  });
});

describe("askAssistant", () => {
  it("uses Groq with the pinned model and settings", async () => {
    let sent: { url: string; body: Record<string, unknown> } | null = null;
    const f = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return ok("hi");
    }) as unknown as typeof fetch;
    const r = await askAssistant(q, { GROQ_API_KEY: "k" }, f);
    expect(r).toEqual({ ok: true, text: "hi", provider: "groq" });
    expect(sent!.url).toContain("api.groq.com");
    expect(sent!.body.model).toBe(AI_SETTINGS.groqModel);
    expect(sent!.body.temperature).toBe(AI_SETTINGS.temperature);
    expect((sent!.body.messages as ChatMessage[])[0].role).toBe("system");
  });

  it("falls back to Cloudflare when Groq hits its limit", async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return url.includes("groq") ? new Response("{}", { status: 429 }) : ok("backup");
    }) as unknown as typeof fetch;
    const r = await askAssistant(q, { GROQ_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "t" }, f);
    expect(r).toEqual({ ok: true, text: "backup", provider: "cloudflare" });
    expect(urls[1]).toContain("/accounts/acc/ai/v1/chat/completions");
  });

  it("explains both failures when neither answers", async () => {
    const f = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    const r = await askAssistant(q, { GROQ_API_KEY: "k" }, f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("free limit reached");
  });
});
