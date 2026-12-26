import { describe, expect, it } from "vitest";
import { SCOPE_REPLY } from "../agentScope";
import { offeredTools, startingSkills, SKILLS, guidesFor, type SkillId } from "../agent/skills";
import { runAgent, trimHistory, AGENT_TOOLS, AI_SETTINGS, NOTHING_RAN, SYSTEM_PROMPT, TOOLS, type ChatMessage, type ToolRunner } from "../agent";
import { estimateTokens, fitMessages, messagesTokens } from "../agentTokens";
import { toolJsonSchema, TOOL_NAMES } from "../research/specs";

type Msg = { content?: string | null; tool_calls?: unknown[] };
const reply = (message: Msg) => new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }), { status: 200 });
const q: ChatMessage[] = [{ role: "user", content: "What market data is in the lake?" }];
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

  it.each([
    "I want you to test the BTCUSD stop in intraday bias like take 5min returns for every 5min for the past 1 year and look for any bais we can find.",
    "2024-12-31", "B", "use stop 1% and target 2%", "long only, exit at close",
    "Buy when price closes above yesterday's high, sell at the end of the day",
  ])("hands %s to the model instead of refusing it", async content => {
    let sent: { role: string; content: string }[] = [];
    const f: typeof fetch = async (_u, init) => {
      sent = JSON.parse(String(init?.body)).messages;
      return reply({ content: "On it." });
    };
    const r = await runAgent([{ role: "user", content }], GROQ, noTools, f);
    expect(r).toMatchObject({ ok: true, text: "On it." });
    expect(sent.at(-1)).toEqual({ role: "user", content });
  });

  it("tells the model today's date after the part that never changes", async () => {
    let sent: { role: string; content: string }[] = [];
    const f: typeof fetch = async (_u, init) => {
      sent = JSON.parse(String(init?.body)).messages;
      return reply({ content: "ok" });
    };
    await runAgent(q, GROQ, noTools, f, "market data");
    expect(sent[0].content).not.toContain(new Date().toISOString().slice(0, 10));
    expect(sent[1].content).toContain(new Date().toISOString().slice(0, 10));
    expect(sent[1].content).toContain("market data page");
  });

  it("accepts an in-scope confirmation and ignores arbitrary page text", async () => {
    const f: typeof fetch = async (_url, init) => {
      expect(String(init?.body)).not.toContain("INJECTED");
      return reply({ content: "The backtest uses five-minute bars." });
    };
    const r = await runAgent([...q, { role: "assistant", content: "Should I run it?" }, { role: "user", content: "Yes" }],
      GROQ, noTools, f, "INJECTED");
    expect(r).toMatchObject({ ok: true, providers: ["groq"] });
  });

  it("turns the model's off-topic response into the desk refusal without running tools", async () => {
    const f: typeof fetch = async () => reply({ content: "OUT_OF_SCOPE", tool_calls: [
      { id: "skip", type: "function", function: { name: "list_market_data", arguments: "{}" } },
    ] });
    const r = await runAgent([{ role: "user", content: "For trading, explain Newton's laws of motion." }], GROQ,
      async () => { throw new Error("The scope decision must take precedence"); }, f);
    expect(r).toEqual({ ok: true, text: SCOPE_REPLY, providers: ["groq"], steps: [] });
  });

  it("asks again when a model calls a question that names the market out of scope", async () => {
    const sent: string[] = [];
    const f: typeof fetch = async (_u, init) => {
      sent.push(String(init?.body));
      return reply({ content: sent.length === 1 ? "OUT_OF_SCOPE" : "I can study how Nifty stocks move with the index." });
    };
    const r = await runAgent([{ role: "user", content: "Find any predictability in the Nifty 50 stocks that correlate with nifty50" }], GROQ,
      async () => ({ forModel: "" }), f);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("so it is in scope");
    expect(r).toMatchObject({ ok: true, text: "I can study how Nifty stocks move with the index." });
  });

  const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

  it("carries the whole chat and its tool calls from Groq to Gemini", async () => {
    let calls = 0;
    const history: ChatMessage[] = [{ role: "user", content: "Look at Nifty" }, { role: "assistant", content: "Which bars?" }, { role: "user", content: "5 minute" }];
    const f: typeof fetch = async (url, init) => {
      if (++calls === 1) return reply({ content: "", tool_calls: [{ id: "test", type: "function", function: { name: "run_backtest", arguments: "{}" } }] });
      if (calls === 2) return new Response("{}", { status: 429 });
      expect(url).toBe(GEMINI_URL);
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(AI_SETTINGS.geminiModel);
      expect(body.max_tokens).toBe(AI_SETTINGS.geminiOutputTokens);
      expect(body.max_completion_tokens).toBeUndefined();
      expect(body.messages.filter((m: { role: string }) => m.role === "system")).toHaveLength(1);
      expect(body.messages.slice(1, 4)).toEqual(history);
      // Gemini did not make this call, so it carries the stand in signature.
      expect(body.messages.at(-2).tool_calls[0].extra_content).toEqual({ google: { thought_signature: "skip_thought_signature_validator" } });
      expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "test", content: "180 trades" });
      return reply({ content: "The backtest produced 180 trades." });
    };
    const r = await runAgent(history, { ...GROQ, GEMINI_API_KEY: "g" }, async () => ({ forModel: "180 trades", forUser: { trades: 180 } }), f);
    expect(r).toMatchObject({ ok: true, providers: ["groq", "gemini"], steps: [{ ok: true, result: { trades: 180 } }] });
  });

  it("sends Gemini's signature back to Gemini and keeps it from Groq", async () => {
    let calls = 0;
    const signed = { google: { thought_signature: "abc" } };
    const f: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (++calls === 1) return new Response("{}", { status: 429, headers: { "retry-after": "30" } });
      if (calls === 2) return reply({ tool_calls: [{ id: "a", type: "function", function: { name: "list_market_data", arguments: "{}" }, extra_content: signed } as never] });
      if (calls === 3) {
        expect(url).toBe(GEMINI_URL);
        expect(body.messages.at(-2).tool_calls[0].extra_content).toEqual(signed);
        return new Response("{}", { status: 500 });
      }
      if (String(url).includes("groq")) expect(JSON.stringify(body.messages)).not.toContain("extra_content");
      return reply({ content: "done" });
    };
    const r = await runAgent(q, { ...GROQ, GEMINI_API_KEY: "g" }, noTools, f, undefined, async () => {});
    expect(r).toMatchObject({ ok: true, text: "done" });
  });

  it("tries Flash, then Flash-Lite, then Cloudflare, then the small Groq model", async () => {
    const models: string[] = [];
    const f: typeof fetch = async (_u, init) => {
      models.push(JSON.parse(String(init?.body)).model);
      return new Response("{}", { status: 500 });
    };
    await runAgent(q, { ...GROQ, GEMINI_API_KEY: "g", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }, noTools, f);
    expect(models).toEqual([AI_SETTINGS.groqModel, AI_SETTINGS.geminiModel, AI_SETTINGS.geminiLiteModel, AI_SETTINGS.cloudflareModel, AI_SETTINGS.groqSmallModel]);
  });

  it("refuses calls to tools outside the chat allowlist", async () => {
    let calls = 0;
    const f: typeof fetch = async () => ++calls === 1
      ? reply({ tool_calls: [{ id: "blocked", type: "function", function: { name: "delete_strategy", arguments: "{}" } }] })
      : reply({ content: "That research tool is unavailable." });
    const r = await runAgent(q, { GEMINI_API_KEY: "g" }, noTools, f);
    expect(r).toMatchObject({ ok: true, providers: ["gemini", "gemini"], steps: [{ error: "tool unavailable" }] });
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
    if (!r.ok) expect(r.error).toContain("Groq quota reached");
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

  it("waits out a per minute limit and carries on when Groq is the only provider", async () => {
    const models: string[] = [];
    const waits: number[] = [];
    const f: typeof fetch = async (_u, init) => {
      models.push(JSON.parse(String(init?.body)).model);
      return models.length <= 2 ? new Response("{}", { status: 429, headers: { "retry-after": "20" } }) : reply({ content: "done" });
    };
    const r = await runAgent(q, GROQ, noTools, f, undefined, async (ms) => { waits.push(ms); });
    expect(r).toMatchObject({ ok: true, text: "done" });
    expect(models.slice(0, 2)).toEqual([AI_SETTINGS.groqModel, AI_SETTINGS.groqSmallModel]);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(19_000);
  });

  it("gives up on a daily limit and names the smaller model when it answers", async () => {
    const f: typeof fetch = async (_u, init) =>
      JSON.parse(String(init?.body)).model === AI_SETTINGS.groqModel
        ? new Response("{}", { status: 429, headers: { "retry-after": "5000" } })
        : reply({ content: "small" });
    const r = await runAgent(q, GROQ, noTools, f, undefined, async () => { throw new Error("must not wait"); });
    expect(r).toMatchObject({ ok: true, providers: ["groq_small"] });
  });

  it("asks once more when Groq refuses a badly formed tool call, and once with less text when it is too large", async () => {
    let n = 0;
    const sizes: number[] = [];
    const long: ChatMessage[] = [{ role: "user", content: "stop 1.25% target 2.50% ".repeat(350) }];
    const f: typeof fetch = async (_u, init) => {
      sizes.push(String(init?.body).length);
      n++;
      if (n === 1) return new Response(JSON.stringify({ error: { code: "tool_use_failed" } }), { status: 400 });
      if (n === 2) return new Response("{}", { status: 413 });
      return reply({ content: "ok" });
    };
    expect(await runAgent(long, GROQ, noTools, f)).toMatchObject({ ok: true, providers: ["groq"] });
    expect(sizes[2]).toBeLessThan(sizes[1]);
  });
});

describe("request size", () => {
  const big = "bucket 09:15 | 243 | 1.25 | 2.31 | 0.041 | 55.1\n".repeat(200);
  const code = "def strategy(bars, ex):\n" + "    x = bars['close'].rolling(20).mean()\n".repeat(120);

  it("keeps every request of a long question inside Groq's 8K tokens a minute", async () => {
    let n = 0;
    const f: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body));
      const tokens = estimateTokens(JSON.stringify(body.tools ?? [])) + messagesTokens(body.messages) + body.max_completion_tokens;
      expect(tokens).toBeLessThanOrEqual(AI_SETTINGS.requestTokens);
      // Every tool result still answers a call in the same request, and every call is valid JSON.
      const ids = new Set(body.messages.flatMap((m: { tool_calls?: { id: string; function: { arguments: string } }[] }) => (m.tool_calls ?? []).map((c) => { JSON.parse(c.function.arguments); return c.id; })));
      for (const m of body.messages) if (m.role === "tool") expect(ids.has(m.tool_call_id)).toBe(true);
      expect(body.messages.some((m: { role: string; content: string }) => m.role === "user" && m.content.startsWith("Test my idea"))).toBe(true);
      n++;
      return n < AI_SETTINGS.maxSteps
        ? reply({ tool_calls: [{ id: `c${n}`, type: "function", function: { name: "check_strategy_code", arguments: JSON.stringify({ market: "nse", code }) } }] })
        : reply({ content: "done" });
    };
    const history: ChatMessage[] = [
      { role: "user", content: "Earlier question. ".repeat(100) }, { role: "assistant", content: "Earlier answer. ".repeat(100) },
      { role: "user", content: "Test my idea on NIFTY." },
    ];
    expect(await runAgent(history, GROQ, async () => ({ forModel: big }), f)).toMatchObject({ ok: true, text: "done" });
    expect(n).toBe(AI_SETTINGS.maxSteps);
  });

  it("leaves room for a real conversation next to the prompt and the tools", () => {
    for (const skill of Object.keys(SKILLS) as SkillId[]) {
      const tools = offeredTools(["test", skill], true);
      expect(tools.map((t) => t.function.name)).toEqual(expect.arrayContaining([...SKILLS[skill].tools, "use_skill"]));
      const fixed = estimateTokens(SYSTEM_PROMPT) + estimateTokens(guidesFor(["test", skill])) + estimateTokens(JSON.stringify(tools)) + AI_SETTINGS.maxOutputTokens;
      expect(AI_SETTINGS.requestTokens - fixed, skill).toBeGreaterThan(2_000);
    }
  });

  it("offers the code run only once a check exists", async () => {
    const offered: string[][] = [];
    let n = 0;
    const f: typeof fetch = async (_u, init) => {
      offered.push(JSON.parse(String(init?.body)).tools.map((t: { function: { name: string } }) => t.function.name));
      return n++ ? reply({ content: "ok" }) : reply({ tool_calls: [{ id: "c", type: "function", function: { name: "check_strategy_code", arguments: "{}" } }] });
    };
    await runAgent(q, GROQ, async () => ({ forModel: "Check PASSED. Run id r1." }), f);
    expect(offered[0]).not.toContain("run_python_strategy");
    expect(offered[1]).toContain("run_python_strategy");
  });
});

describe("skills", () => {
  const call = (name: string, args: object) => reply({ tool_calls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

  it("adds the asked skill to the next request without showing a step", async () => {
    const offered: string[][] = [];
    const f: typeof fetch = async (_u, init) => {
      offered.push(JSON.parse(String(init?.body)).tools.map((t: { function: { name: string } }) => t.function.name));
      return offered.length === 1 ? call("use_skill", { skill: "strategies" }) : reply({ content: "ok" });
    };
    const r = await runAgent(q, GROQ, noTools, f);
    expect(offered[0]).not.toContain("save_strategy");
    expect(offered[1]).toEqual(expect.arrayContaining(["save_strategy", "list_strategies", "test_idea"]));
    expect(r).toMatchObject({ ok: true, steps: [] });
  });

  it("starts a follow up with the skill the last answer used", () => {
    expect(startingSkills("Saved.\n\n[App note, not shown to the user. Tools used for this answer:\nsave_strategy {}]")).toEqual(["test", "strategies"]);
    expect(startingSkills("")).toEqual(["test"]);
  });

  it("answers straight after queueing a job, since the job cannot start until then", async () => {
    const tools: unknown[] = [];
    const f: typeof fetch = async (_u, init) => {
      tools.push(JSON.parse(String(init?.body)).tools);
      return tools.length === 1 ? call("submit_job", {}) : reply({ content: "Queued." });
    };
    const r = await runAgent(q, GROQ, async () => ({ forModel: "Queued job j1.", forUser: { id: "j1", status: "queued" } }), f);
    expect(tools[1]).toBeUndefined();
    expect(r).toMatchObject({ ok: true, text: "Queued." });
  });

  it("can reach every research tool", () => {
    expect([...AGENT_TOOLS].sort()).toEqual([...TOOL_NAMES].sort());
  });
});

describe("agent tool list", () => {
  it("keeps every argument and required field of the full schemas, except the settings the desk fills in", () => {
    for (const t of TOOLS) {
      const full = toolJsonSchema(t.function.name) as { properties?: object; required?: string[] };
      const mine = t.function.parameters as { properties?: object; required?: string[] };
      const left = Object.keys(full.properties ?? {});
      expect(Object.keys(mine.properties ?? {})).toEqual(left);
      const filled = t.function.name === "time_of_day_profile" ? ["timeframe", "tz", "return_kind", "fdr_alpha", "bucket_minutes"] : t.function.name === "series_stats" ? ["timeframe", "level", "max_lag", "vr_lags"] : ["execution"];
      expect(mine.required).toEqual(full.required?.filter((k) => !filled.includes(k)));
    }
    const bt = TOOLS.find((t) => t.function.name === "run_backtest")!.function.parameters as { properties: { execution: { required?: string[] } } };
    expect(bt.properties.execution.required).toBeUndefined();
  });
});

const sse = (...chunks: object[]) => {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  // Cut into small pieces, as a network would.
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
};
const delta = (d: object, finish_reason: string | null = null) => ({ choices: [{ delta: d, finish_reason }] });
const follow = () => {
  const seen: string[] = [];
  return { seen, live: { text: (d: string) => void seen.push(d), reset: () => void seen.push("<reset>"), step: (s: { tool: string }) => void seen.push(`<${s.tool}>`) } };
};
const streamed = (history: ChatMessage[], f: typeof fetch, live: ReturnType<typeof follow>["live"], tools: ToolRunner = noTools) =>
  runAgent(history, GROQ, tools, f, undefined, undefined, undefined, live);

describe("runAgent followed by a page", () => {
  it("passes the words on as they arrive", async () => {
    let asked: unknown;
    const f = (async (_u: string, init: RequestInit) => {
      asked = JSON.parse(String(init.body)).stream;
      return sse(delta({ content: "The lake " }), delta({ content: "is empty." }, "stop"));
    }) as unknown as typeof fetch;
    const { seen, live } = follow();
    const r = await streamed(q, f, live);
    expect(asked).toBe(true);
    expect(seen).toEqual(["The lake ", "is empty."]);
    expect(r).toMatchObject({ ok: true, text: "The lake is empty." });
  });

  it("puts a tool call sent in pieces back together, and takes back the words that came with it", async () => {
    let calls = 0;
    const ran: unknown[] = [];
    const f = (async () =>
      ++calls === 1
        ? sse(delta({ content: "Looking." }), delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "list_market_data", arguments: '{"mar' } }] }),
            delta({ tool_calls: [{ index: 0, function: { arguments: 'ket":"nse"}' } }] }, "tool_calls"))
        : sse(delta({ content: "Nothing there." }, "stop"))) as unknown as typeof fetch;
    const { seen, live } = follow();
    const r = await streamed(q, f, live, async (_n, args) => { ran.push(args); return { forModel: "none" }; });
    expect(ran).toEqual([{ market: "nse" }]);
    expect(seen).toEqual(["Looking.", "<reset>", "<list_market_data>", "Nothing there."]);
    expect(r).toMatchObject({ ok: true, text: "Nothing there." });
  });

  it("never shows the out of scope marker", async () => {
    const f = (async () => sse(delta({ content: "OUT_" }), delta({ content: "OF_SCOPE" }, "stop"))) as unknown as typeof fetch;
    const { seen, live } = follow();
    const r = await streamed(q, f, live);
    expect(seen).toEqual([]);
    expect(r).toMatchObject({ ok: true, text: SCOPE_REPLY });
  });

  it("holds back a reply that the nudge may replace", async () => {
    const whole: ChatMessage[] = [{ role: "user", content: "Test a 15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk." }];
    let calls = 0;
    // The reply that may be nudged is asked for in one piece, so nothing of it can reach the page.
    const f = (async () =>
      ++calls === 1 ? reply({ content: "How many bars?" }) : sse(delta({ content: "Here it is." }, "stop"))) as unknown as typeof fetch;
    const { seen, live } = follow();
    const r = await streamed(whole, f, live);
    expect(seen).toEqual(["Here it is."]);
    expect(r).toMatchObject({ ok: true, text: "Here it is." });
  });

  it("asks the same provider again in one piece when its stream breaks", async () => {
    const bodies: boolean[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      const stream = JSON.parse(String(init.body)).stream as boolean;
      bodies.push(stream);
      return stream
        ? new Response('data: {"choices":[{"delta":{"content":"Half"}}]}\n\n', { headers: { "content-type": "text/event-stream" } })
        : reply({ content: "Whole." });
    }) as unknown as typeof fetch;
    const { seen, live } = follow();
    const r = await streamed(q, f, live);
    expect(bodies).toEqual([true, false]);
    expect(seen).toEqual(["Half", "<reset>"]);
    expect(r).toMatchObject({ ok: true, text: "Whole.", providers: ["groq"] });
  });

  it("asks for whole replies when nothing is following", async () => {
    let asked: unknown;
    const f = (async (_u: string, init: RequestInit) => {
      asked = JSON.parse(String(init.body)).stream;
      return reply({ content: "hi" });
    }) as unknown as typeof fetch;
    await runAgent(q, GROQ, noTools, f);
    expect(asked).toBe(false);
  });
});

describe("keeping the user's request", () => {
  const big = "nse/NIFTY 1m: 500000 bars, 2020-01-01 to 2026-12-22 ".repeat(75).slice(0, 4000);
  const call = (i: number) => [
    { role: "assistant" as const, content: "", tool_calls: [{ id: `c${i}`, type: "function" as const, function: { name: "list_market_data", arguments: "{}" } }] },
    { role: "tool" as const, tool_call_id: `c${i}`, content: big },
  ];

  it("shortens tool results before it forgets what was asked", () => {
    const messages = [
      { role: "system" as const, content: "word ".repeat(1100) }, { role: "user" as const, content: "test 2SD on Nifty, stop 50, target mid" },
      { role: "assistant" as const, content: "A or B?" }, { role: "user" as const, content: "Yes go ahead" }, ...call(1), ...call(2), ...call(3),
    ];
    const said = fitMessages(messages, 3_000).filter((m) => m.role === "user").map((m) => m.content);
    expect(said).toEqual(["test 2SD on Nifty, stop 50, target mid", "Yes go ahead"]);
  });

  it("does not let a reply say a test is running when none was started", async () => {
    let n = 0;
    const f = (async () => { n++; return new Response(JSON.stringify({ choices: [{ message: { content: "Running tests…" } }] }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    const reply = await runAgent([{ role: "user", content: "test my idea" }], GROQ, async () => ({ forModel: "" }), f);
    expect(reply).toMatchObject({ ok: true, text: NOTHING_RAN });
    expect(n).toBe(2);
  });
});
