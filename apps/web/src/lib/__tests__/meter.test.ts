import { describe, expect, it } from "vitest";
import { firstDecision, runAgent } from "../agent";
import { neurons, OVERLOADED, restFor, TEST_SHARE, TOO_LATE, usedToday, waitFor, type CallRow, type Meter } from "../meter";
import { CASES, LOOKED_UP, storedName, summarise, type StatRow } from "../modelCases";

const now = new Date("2026-12-24T10:00:00Z");
const ago = (seconds: number, extra: Partial<CallRow> = {}): CallRow => ({ at: new Date(now.getTime() - seconds * 1000), outcome: "ok", tokensIn: 100, tokensOut: 0, ...extra });

describe("waitFor", () => {
  it("lets a call through when nothing was used", () => {
    expect(waitFor([], "groq", 7_000, now)).toBe(0);
  });
  it("waits for the oldest call to leave the minute when tokens are used up", () => {
    expect(waitFor([ago(20, { tokensIn: 6_000 })], "groq", 3_000, now)).toBe(40_000);
  });
  it("lets a single large call try an empty minute rather than wait forever", () => {
    expect(waitFor([], "groq", 9_000, now)).toBe(0);
  });
  it("counts Gemini requests per minute", () => {
    expect(waitFor([1, 2, 3, 4, 5].map((s) => ago(s * 10)), "gemini", 100, now)).toBe(10_000);
  });
  it("closes Gemini for the day until midnight in California", () => {
    // 10:00 UTC is 02:00 in Los Angeles in December, so the day ends 22 hours later.
    const rows = Array.from({ length: 20 }, () => ago(3_600));
    expect(waitFor(rows, "gemini", 100, now)).toBe(22 * 3_600_000);
    expect(waitFor(Array.from({ length: 20 }, () => ago(3 * 3_600)), "gemini", 100, now)).toBe(0);
  });
  it("closes Cloudflare when the day's neurons are spent, until midnight UTC", () => {
    expect(neurons(1_000_000, 1_000_000)).toBe(100_000);
    const rows = [ago(3_600, { tokensIn: 320_000 })];
    expect(waitFor(rows, "cloudflare", 7_000, now)).toBe(14 * 3_600_000);
  });
  it("knows Groq's 100 requests a day, however small they are", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ago(7_200 - i, { tokensIn: 10 }));
    expect(waitFor(rows, "groq", 100, now)).toBe(22 * 3_600_000);
    expect(waitFor(rows.slice(1), "groq", 100, now)).toBe(0);
  });
  it("stops a test at half of the day and leaves the rest to the chat", () => {
    const rows = [ago(3_600, { tokensIn: 160_000 })];
    expect(usedToday(rows, "cloudflare", now)).toBeCloseTo(0.51, 2);
    expect(waitFor(rows, "cloudflare", 3_000, now, TEST_SHARE)).toBe(14 * 3_600_000);
    expect(waitFor(rows, "cloudflare", 3_000, now)).toBe(0);
  });
  it("queues behind calls still running, but not lost ones", () => {
    const busy = [ago(5, { outcome: "pending" }), ago(5, { outcome: "pending" })];
    expect(waitFor(busy, "groq", 100, now)).toBe(3_000);
    expect(waitFor([ago(90, { outcome: "pending" }), ago(90, { outcome: "pending" })], "groq", 100, now)).toBe(0);
  });
});

const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 111, completion_tokens: 7 } }), { status: 200 });
const q = [{ role: "user" as const, content: "What data is there?" }];
const keys = { GROQ_API_KEY: "k", GEMINI_API_KEY: "g" };
const noTools = async () => ({ forModel: "" });

describe("restFor", () => {
  it("rests ten minutes after an overload, until a call works again", () => {
    expect(restFor([ago(60, { outcome: `${OVERLOADED} (error 503)` })], now)).toBe(540_000);
    expect(restFor([ago(60, { outcome: TOO_LATE }), ago(5, { outcome: "pending" })], now)).toBe(540_000);
    expect(restFor([ago(60, { outcome: TOO_LATE }), ago(30)], now)).toBe(0);
    expect(restFor([ago(700, { outcome: TOO_LATE })], now)).toBe(0);
    expect(restFor([], now)).toBe(0);
  });
});

describe("metered calls", () => {
  const recorder = (full: Record<string, number> = {}) => {
    const done: object[] = [];
    const meter: Meter = {
      reserve: async (provider) => full[provider] ? { wait: full[provider] } : { done: async (r) => { done.push({ provider, ...r }); } },
    };
    return { done, meter };
  };

  it("records the provider's own token count and every failure", async () => {
    const { done, meter } = recorder();
    let n = 0;
    await runAgent(q, keys, noTools, async () => (++n === 1 ? new Response("{}", { status: 500 }) : reply("none")), undefined, undefined, undefined, undefined, meter);
    expect(done).toMatchObject([
      { provider: "groq", outcome: "error 500" },
      { provider: "gemini", outcome: "ok", tokensIn: 111, tokensOut: 7, estimated: false },
    ]);
  });

  it("skips a provider whose day is used up without calling it", async () => {
    const { meter } = recorder({ groq: 3_600_000 });
    const urls: string[] = [];
    const r = await runAgent(q, keys, noTools, async (u) => { urls.push(String(u)); return reply("ok"); }, undefined, undefined, undefined, undefined, meter);
    expect(r).toMatchObject({ ok: true, providers: ["gemini"] });
    expect(urls).toHaveLength(1);
  });

  const tool = (name: string, args: object) => new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: "1", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }));
  const byName = (name: string) => CASES.find((c) => c.name === name)!;
  it("tells a test that the rest of the day is kept for the chat", async () => {
    const c = byName("RSI rule");
    expect(await firstDecision(c.history, "groq", keys, LOOKED_UP, c.passes, async () => { throw new Error("must not call"); }, { reserve: async () => ({ wait: 9e6, kept: true }) }))
      .toEqual({ error: expect.stringContaining("kept for the chat") });
  });
  const decide = async (name: string, ...answers: Response[]) => {
    const bodies: { tools: { function: { name: string; description: string } }[]; messages: { role: string; content: string }[] }[] = [], c = byName(name);
    const step = await firstDecision(c.history, "gemini_lite", keys, LOOKED_UP, c.passes, async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return answers.shift()!; });
    return { step, bodies, passed: "calls" in step && c.passes(step) };
  };

  it("follows a model past a look up to what it decides, as the agent does", async () => {
    const { step, bodies, passed } = await decide("Moving average cross", tool("list_market_data", { search: "NIFTY" }), tool("test_idea", { template: "ma_cross", params: { direction: "long" } }));
    expect(passed).toBe(true);
    expect(step).toMatchObject({ looks: 1 });
    expect(bodies[1].messages.at(-1)).toMatchObject({ role: "tool", content: LOOKED_UP });
  });
  it("takes a look up as the answer when that is what was asked, and fails a model that only looks things up", async () => {
    expect((await decide("What data is there", tool("list_market_data", {}))).bodies).toHaveLength(1);
    const look = () => tool("list_market_data", { search: "NIFTY" });
    const { passed, bodies } = await decide("Moving average cross", look(), look(), look());
    expect([passed, bodies.length]).toEqual([false, 3]);
  });
  it("gives a loaded skill to the next request and no longer offers it", async () => {
    const { bodies } = await decide("Moving average cross", tool("use_skill", { skill: "ml" }), reply("done"));
    const offer = (n: number) => bodies[n].tools.find((t) => t.function.name === "use_skill")!.function.description;
    expect(bodies[1].tools.map((t) => t.function.name)).toContain("train_ml_model");
    expect([offer(0).includes("train_ml_model"), offer(1).includes("train_ml_model")]).toEqual([true, false]);
    expect(offer(0)).not.toContain("time_of_day_profile");
  });

  it("waits as long as Google says in the body, but not for a daily limit", async () => {
    const limit = (quota: string) => new Response(JSON.stringify({ error: { code: 429, details: [{ quotaId: quota }, { retryDelay: "12.5s" }] } }), { status: 429 });
    expect((await decide("RSI rule", limit("GenerateRequestsPerMinutePerProjectPerModel-FreeTier"))).step).toEqual({ waitMs: 12_500 });
    expect((await decide("RSI rule", limit("GenerateRequestsPerDayPerProjectPerModel-FreeTier"))).step).toEqual({ error: "quota reached" });
  });
  it("names an overloaded model and a refusal's code", async () => {
    expect((await decide("RSI rule", new Response("{}", { status: 503 }))).step).toEqual({ error: "is overloaded (error 503)" });
    expect((await decide("RSI rule", ...[1, 2].map(() => new Response('{"error":{"code":"context_wrong"}}', { status: 400 })))).step).toEqual({ error: "refused the request (context_wrong)" });
  });
  // The replies that failed on 24 December 2026, shortened.
  it.each([
    ["Lead and lag", "OUT_OF_SCOPE", tool("compare_series", { market: "nse", symbol: "BANKNIFTY", other_market: "nse", other_symbol: "NIFTY", timeframe: "5m" })],
    ["Bitcoin time of day bias", "I need the slot length. A. 60 minutes B. 15 minutes?", tool("time_of_day_profile", { market: "binance", symbol: "BTCUSDT", timeframe: "5m", start: "2025-12-24", group: "time_of_day" })],
    ["Daily range", "Which period would you like?", tool("series_stats", { market: "bse", symbol: "SENSEX" })],
    ["Answer to a bar size question", "Please confirm the stop and target. Let me know.", tool("test_idea", { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { range_bars: 3 } })],
  ])("reminds a model once that nothing is missing: %s", async (name, asked, then) => {
    const { step, bodies, passed } = await decide(name, reply(asked), then);
    expect([passed, bodies.length]).toEqual([true, 2]);
    expect(step).toMatchObject({ reminded: true, fromWords: false });
    expect(bodies[1].messages.at(-1)!.content).toContain("App note, not from the user");
  });
  it("sends the comparing tool at once when asked whether one index leads another", async () => {
    const { bodies } = await decide("Lead and lag", tool("compare_series", { symbol: "BANKNIFTY", other_symbol: "NIFTY" }));
    expect(bodies[0].tools.map((t) => t.function.name)).toContain("compare_series");
  });
  it.each(["Opening range breakout", "Moving average cross", "Gap fade", "Clock time trade", "Band reversal"])("fills the card from the words when a model asks twice: %s", async (name) => {
    const { step, passed } = await decide(name, reply("Which do you want?"), reply("Please confirm A or B?"));
    expect(step).toMatchObject({ fromWords: true });
    expect(passed).toBe(true);
  });
  it("judges the card and not the raw call: the stored name of Bank Nifty, and a stop the model left out", async () => {
    expect((await decide("Gap fade", tool("test_idea", { market: "nse", symbol: "NIFTY_BANK", timeframe: "5m", template: "gap", params: { gap_pct: 0.5, mode: "fade", direction: "both" } }))).passed).toBe(true);
    // Words cannot repair a wrong instrument the user never named, or the wrong rule.
    expect((await decide("RSI rule", tool("test_idea", { market: "nse", symbol: "INFY", timeframe: "15m", template: "rsi_reversion", params: { lower: 30, upper: 70, exit_level: 50, direction: "long" } }))).passed).toBe(false);
    expect((await decide("Moving average cross", tool("test_idea", { market: "nse", symbol: "NIFTY", timeframe: "15m", template: "gap", params: {} }))).passed).toBe(false);
  });
  // The replies that failed later on 24 December 2026.
  it.each([
    ["Lead and lag", tool("compare_series", { market: "nse", symbol: "NIFTY_BANK", other_market: "nse", other_symbol: "NIFTY 50", timeframe: "5m", start: null, end: null })],
    ["RSI rule", tool("test_idea", { market: "nse", symbol: "RELIANCE", timeframe: "15m", code: "PARAMS = {}\ndef strategy(bars, ex):\n    return []" })],
    ["Bitcoin time of day bias", tool("time_of_day_profile", { market: "binance", symbol: "BTC", timeframe: "1h", bucket_minutes: 60, group: "time_of_day", tz: null })],
  ])("repairs what the model sent: %s", async (name, sent) => {
    const { passed, step } = await decide(name, sent);
    expect([passed, JSON.stringify(step).includes("null")]).toEqual([true, false]);
  });
  it("lets Groq accept null for a setting left out, and records which one it refused", async () => {
    const c = byName("Bitcoin time of day bias"), bodies: { tools: { function: { name: string; parameters: { properties: Record<string, { type: unknown }> } } }[] }[] = [];
    const refused = () => new Response(JSON.stringify({ error: { code: "tool_use_failed", message: "tool call validation failed: errors: [`/end`: expected string, but got null]", failed_generation: "secret words" } }), { status: 400 });
    const step = await firstDecision(c.history, "groq", keys, LOOKED_UP, c.passes, async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return refused(); });
    expect(step).toEqual({ error: "could not form a valid tool call (end: expected string, but got null)" });
    const { end, symbol } = bodies[0].tools.find((t) => t.function.name === "time_of_day_profile")!.function.parameters.properties;
    expect([end.type, symbol.type]).toEqual([["string", "null"], "string"]);
  });
  it("asks once more after a badly written call, as the chat does", async () => {
    const bad = () => new Response('{"error":{"code":"tool_use_failed"}}', { status: 400 });
    expect((await decide("Correlation of two instruments", bad(), tool("compare_series", { symbol: "NIFTY", other_symbol: "RELIANCE" }))).passed).toBe(true);
    expect((await decide("Correlation of two instruments", bad(), bad())).step).toEqual({ error: "could not form a valid tool call" });
  });
  it("does not push a model that rightly asks or refuses", async () => {
    for (const [name, text] of [["Missing rules, must ask", "Which rule?"], ["Unclear idea, must ask", "How do you define support?"], ["Off topic, must refuse", "OUT_OF_SCOPE"]]) {
      const { bodies, passed } = await decide(name, reply(text));
      expect([name, passed, bodies.length]).toEqual([name, true, 1]);
    }
  });
  it("goes straight to the next model while one rests after being overloaded", async () => {
    const urls: string[] = [];
    const meter: Meter = { reserve: async (p) => (p === "groq" ? { wait: 60_000, busy: true } : { done: async () => {} }) };
    const r = await runAgent(q, keys, noTools, async (u) => { urls.push(String(u)); return reply("ok"); }, undefined, async () => { throw new Error("must not wait"); }, undefined, undefined, meter);
    expect(r).toMatchObject({ ok: true, providers: ["gemini"] });
    expect(urls).toHaveLength(1);
  });
});

describe("summarise", () => {
  const row = (seconds: number, extra: Partial<StatRow>): StatRow =>
    ({ provider: "groq", outcome: "ok", ms: 1_000, tokensIn: 10, tokensOut: 5, passed: null, ...extra, testCase: extra.testCase ? storedName(extra.testCase, extra.testCase === "a" && extra.ms === 1) : null, at: ago(seconds).at });

  it("passes a case only when its newest three runs all pass", () => {
    const [s] = summarise([
      row(50, { testCase: "a", passed: false }), row(30, { testCase: "a", passed: true }), row(20, { testCase: "a", passed: true }), row(10, { testCase: "a", passed: true }),
      row(15, { testCase: "b", passed: true }), row(14, { testCase: "c", passed: false }), row(13, { testCase: "a", ms: 1, passed: false }),
      row(12, { outcome: "quota reached" }),
    ]);
    expect(s).toMatchObject({ calls: 8, failed: 1, lastFailure: "quota reached" });
    expect(s.plain).toEqual({ passed: 1, tested: 2, need: { a: 0, b: 2, c: 0 } });
    expect(s.taught).toEqual({ passed: 0, tested: 1, need: { a: 0 } });
    // Scores from the old way of testing are left out.
    expect(summarise([{ ...row(5, {}), testCase: "a", passed: false }])[0].plain.tested).toBe(0);
  });
});
