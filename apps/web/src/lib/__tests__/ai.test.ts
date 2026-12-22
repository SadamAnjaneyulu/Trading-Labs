import { describe, expect, it } from "vitest";
import { SCOPE_REPLY } from "../agentScope";
import { offeredTools, startingGroups, TOOL_GROUPS, type ToolGroup } from "../agentGroups";
import { runAgent, trimHistory, AGENT_TOOLS, AI_SETTINGS, SYSTEM_PROMPT, TOOLS, type ChatMessage, type ToolRunner } from "../ai";
import { estimateTokens, messagesTokens } from "../agentTokens";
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

  it("preserves completed tool calls across Groq quota fallback to NVIDIA NIM", async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (url, init) => {
      urls.push(String(url));
      if (urls.length === 1) return reply({ content: "", tool_calls: [
        { id: "test", type: "function", function: { name: "run_backtest", arguments: "{}" } },
      ] });
      if (urls.length === 2) return new Response("{}", { status: 429 });
      expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(AI_SETTINGS.nvidiaModel);
      expect(body.max_tokens).toBe(AI_SETTINGS.maxOutputTokens);
      expect(body.max_completion_tokens).toBeUndefined();
      // Values the NVIDIA model page documents: one opening system message, low effort, tools.
      expect(body.reasoning_effort).toBe("low");
      expect(body.tools.length).toBeGreaterThan(0);
      expect(body.messages.filter((m: { role: string }) => m.role === "system")).toHaveLength(1);
      expect(body.messages[0].content).toContain("Today is ");
      expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "test", content: "180 trades" });
      return reply({ content: "The backtest produced 180 trades." });
    };
    const executed: string[] = [];
    const r = await runAgent(q, { ...GROQ, NVIDIA_API_KEY: "nim" }, async name => {
      executed.push(name);
      return { forModel: "180 trades", forUser: { trades: 180 } };
    }, f);
    expect(r).toMatchObject({ ok: true, providers: ["groq", "nvidia"], steps: [{ ok: true, result: { trades: 180 } }] });
    expect(executed).toEqual(["run_backtest"]);
  });

  it("runs NVIDIA as the only model and refuses calls to tools outside the chat allowlist", async () => {
    let calls = 0;
    const f: typeof fetch = async (url) => {
      expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
      return ++calls === 1 ? reply({ tool_calls: [{
        id: "blocked", type: "function", function: { name: "delete_strategy", arguments: "{}" },
      }] }) : reply({ content: "That research tool is unavailable." });
    };
    const r = await runAgent(q, { NVIDIA_API_KEY: "nim" }, noTools, f);
    expect(r).toMatchObject({ ok: true, providers: ["nvidia", "nvidia"], steps: [{ error: "tool unavailable" }] });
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
    for (const group of Object.keys(TOOL_GROUPS) as ToolGroup[]) {
      const tools = offeredTools(["backtest", group], true);
      expect(tools.map((t) => t.function.name)).toEqual(expect.arrayContaining([...TOOL_GROUPS[group], "load_tools"]));
      const fixed = estimateTokens(SYSTEM_PROMPT) + estimateTokens(JSON.stringify(tools)) + AI_SETTINGS.maxOutputTokens;
      expect(AI_SETTINGS.requestTokens - fixed).toBeGreaterThan(2_000);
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

describe("loading tools", () => {
  const call = (name: string, args: object) => reply({ tool_calls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

  it("adds the asked group to the next request without showing a step", async () => {
    const offered: string[][] = [];
    const f: typeof fetch = async (_u, init) => {
      offered.push(JSON.parse(String(init?.body)).tools.map((t: { function: { name: string } }) => t.function.name));
      return offered.length === 1 ? call("load_tools", { group: "strategies" }) : reply({ content: "ok" });
    };
    const r = await runAgent(q, GROQ, noTools, f);
    expect(offered[0]).not.toContain("save_strategy");
    expect(offered[1]).toEqual(expect.arrayContaining(["save_strategy", "list_strategies", "test_idea"]));
    expect(r).toMatchObject({ ok: true, steps: [] });
  });

  it("starts a follow up with the group the last answer used", () => {
    expect(startingGroups("Saved.\n\n[App note, not shown to the user. Tools used for this answer:\nsave_strategy {}]")).toEqual(["backtest", "strategies"]);
    expect(startingGroups("")).toEqual(["backtest"]);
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
      const filled = t.function.name === "time_of_day_profile" ? ["timeframe", "tz", "return_kind", "fdr_alpha"] : ["execution"];
      expect(mine.required).toEqual(full.required?.filter((k) => !filled.includes(k)));
    }
    const bt = TOOLS.find((t) => t.function.name === "run_backtest")!.function.parameters as { properties: { execution: { required?: string[] } } };
    expect(bt.properties.execution.required).toBeUndefined();
  });
});
