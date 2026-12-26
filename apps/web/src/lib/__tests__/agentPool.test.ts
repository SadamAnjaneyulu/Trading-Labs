import { describe, expect, it } from "vitest";
import { callAny, configured, freshHealth, targets } from "../agent/providers";
import { LIMITS } from "../meter";

const ALL = { GROQ_API_KEY: "g", GEMINI_API_KEY: "m", SAMBANOVA_API_KEY: "s", OPENROUTER_API_KEY: "o", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "c" };
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });

describe("the free provider pool", () => {
  it("tries Groq, then the same model on SambaNova, then the rest, with the small Groq model last", () => {
    expect(configured(ALL)).toEqual(["groq", "sambanova", "gemini", "gemini_lite", "cloudflare", "openrouter", "groq_small"]);
  });
  it("works with only the new free keys", () => {
    expect(configured({ OPENROUTER_API_KEY: "o" })).toEqual(["openrouter"]);
    expect(configured({ SAMBANOVA_API_KEY: "s" })).toEqual(["sambanova"]);
  });
  it("knows each new provider's daily allowance", () => {
    expect(LIMITS.sambanova.perDay).toBe(20);
    expect(LIMITS.openrouter.perDay).toBe(50);
  });
  it("moves to SambaNova when Groq is at its daily limit", async () => {
    const seen: string[] = [];
    const fetcher = (async (url: string) => {
      seen.push(new URL(url).host);
      return url.includes("groq") ? new Response("{}", { status: 429, headers: { "retry-after": "86400" } }) : ok("hello");
    }) as unknown as typeof fetch;
    const got = await callAny(targets({ GROQ_API_KEY: "g", SAMBANOVA_API_KEY: "s" }), freshHealth(), [{ role: "user", content: "hi" }], null, fetcher, Date.now() + 60_000, async () => {});
    expect(got?.provider).toBe("sambanova");
    expect(got?.reply.content).toBe("hello");
    expect(seen[0]).toBe("api.groq.com");
  });
  it("sends SambaNova max_tokens and OpenRouter the free router", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return ok("x"); }) as unknown as typeof fetch;
    for (const env of [{ SAMBANOVA_API_KEY: "s" }, { OPENROUTER_API_KEY: "o" }])
      await callAny(targets(env), freshHealth(), [{ role: "user", content: "hi" }], null, fetcher, Date.now() + 60_000, async () => {});
    expect(bodies[0]).toMatchObject({ model: "gpt-oss-120b", max_tokens: expect.any(Number) });
    expect(bodies[1]).toMatchObject({ model: "openrouter/free" });
  });
});
