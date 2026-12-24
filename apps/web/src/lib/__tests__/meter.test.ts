import { describe, expect, it } from "vitest";
import { firstStep, runAgent } from "../ai";
import { neurons, waitFor, type CallRow, type Meter } from "../meter";
import { CASES, summarise, type StatRow } from "../modelCases";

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

  it("asks one provider for its first step only", async () => {
    const step = await firstStep(CASES[0].history, "gemini", keys, async () => new Response(JSON.stringify({
      choices: [{ message: { tool_calls: [{ id: "1", type: "function", function: { name: "compare_series", arguments: '{"symbol":"NIFTY","other_symbol":"RELIANCE"}' } }] } }],
    })));
    expect("calls" in step && CASES[0].passes(step)).toBe(true);
  });
});

describe("summarise", () => {
  const row = (seconds: number, extra: Partial<StatRow>): StatRow =>
    ({ provider: "groq", outcome: "ok", ms: 1_000, tokensIn: 10, tokensOut: 5, testCase: null, passed: null, ...extra, at: ago(seconds).at });

  it("passes a case only when its newest three runs all pass", () => {
    const [s] = summarise([
      row(50, { testCase: "a", passed: false }), row(30, { testCase: "a", passed: true }), row(20, { testCase: "a", passed: true }), row(10, { testCase: "a", passed: true }),
      row(15, { testCase: "b", passed: true }), row(14, { testCase: "c", passed: false }), row(13, { testCase: "a (with lessons)", passed: false }),
      row(12, { outcome: "quota reached" }),
    ]);
    expect(s).toMatchObject({ calls: 8, failed: 1, lastFailure: "quota reached" });
    expect(s.plain).toEqual({ passed: 1, tested: 2, need: { a: 0, b: 2, c: 0 } });
    expect(s.taught).toEqual({ passed: 0, tested: 1, need: { a: 0 } });
  });
});
