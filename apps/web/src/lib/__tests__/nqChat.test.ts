import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ engine: {} as Record<string, unknown>, db: {} as Record<string, unknown>, rows: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));

import { stepsNote } from "../agentHistory";
import { makeToolRunner } from "../agentTools";
import { NO_VOLATILITY_FILTER, runAgent, type AgentStep, type ChatMessage } from "../agent";
import { isCard, type Card } from "../card";
import { NY_HOURS } from "../draft";
import { chatAccess } from "../runAccess";

/** A chat that failed in December 2026, reworded, run through the real tools with a stand-in for the model. */
type Turn = { role: "user" | "assistant"; content: string; steps?: AgentStep[] };
const say = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });
const call = (name: string, args: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }), { status: 200 });
async function ask(turns: Turn[], ...answers: (() => Response)[]) {
  h.rows = turns.filter((t) => t.role === "assistant").reverse().map((t) => ({ steps: t.steps ?? [], tested: false }));
  const saved = turns.map((t) => ({ role: t.role, content: t.content, note: stepsNote(t.steps ?? []) }));
  const history: ChatMessage[] = saved.map((m) => ({ role: m.role, content: m.note ? `${m.content}\n${m.note}` : m.content }));
  let n = 0;
  const fetcher = vi.fn(async () => answers[Math.min(n++, answers.length - 1)]()) as unknown as typeof fetch;
  const r = await runAgent(history, { GROQ_API_KEY: "k" }, makeToolRunner("u", chatAccess(saved), "chat"), fetcher, undefined, async () => {});
  return { r, cards: r.steps.flatMap((s) => (isCard(s.result) ? [s.result] : [])) as Card[], asked: n };
}
const u = (content: string): Turn => ({ role: "user", content });
const FIRST = "find the Opening Ranege Breakout in NQ 5 min bars stop at other side of the range, target 2 times the risk";
const HIGH = `${FIRST} only on high volatize days`;
const tested: Turn = { role: "assistant", content: "Stopped at step 1. (run id abc123)", steps: [{ tool: "test_idea", args: {}, ok: true, result: {}, runId: "abc123" }] };

beforeEach(() => {
  h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  h.db.chatMessage = { findMany: vi.fn(async () => h.rows) };
  h.db.oosLock = { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) };
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [{ market: "cme", symbol: "NQ", timeframe: "1m" }], options: [] }));
});

describe("the NQ breakout chat", () => {
  it("asks nothing it can put on a card, though the setup name is mistyped", async () => {
    const { cards } = await ask([u(FIRST)], () => say("Which range length would you like? A) 5 minute B) 15 minute"));
    expect(cards).toHaveLength(1);
    expect(cards[0].args).toMatchObject({ market: "cme", symbol: "NQ", timeframe: "5m", template: "opening_range_breakout", hours: NY_HOURS });
    expect(cards[0].args.params).toMatchObject({ stop_type: "range", target_type: "r", target_value: 2 });
    expect(cards[0].problems!.map((p) => p.field)).toEqual(["params.range_bars"]);
  });
  it("keeps the full overnight session when the user says so", async () => {
    const { cards } = await ask([u(`${FIRST}, on the full overnight session`)], () => say("A or B?"));
    expect(cards[0].args.hours).toBeUndefined();
  });
  it("says the volatility filter does not exist instead of asking about it or calling it off topic", async () => {
    const { r, asked } = await ask([u(FIRST), tested, u("Optimize this as eliminating low volatile days")], () => say("OUT_OF_SCOPE"));
    expect([asked, r.ok && r.text]).toEqual([0, NO_VOLATILITY_FILTER]);
  });
  it("never calls a picked option off topic", async () => {
    const { r, asked } = await ask([u(FIRST), tested, { role: "assistant", content: "Which? A) below the median B) below 50 points" }, u("A")], () => say("OUT_OF_SCOPE"));
    expect(asked).toBeGreaterThan(1);
    expect(r.ok && r.text).not.toContain("I can help with markets");
  });
  it("turns a one version backtest call into a whole card that names the filter it leaves out", async () => {
    const { cards } = await ask([u(HIGH)], () => call("run_backtest", {
      market: "cme", symbol: "NQ", timeframe: "1m", resample_minutes: 5, hours: "09:30-16:15 America/New_York", template: "opening_range_breakout", params: { direction: ["both"], range_bars: [3] },
    }));
    expect(cards).toHaveLength(1);
    expect(cards[0].tool).toBe("test_idea");
    // These words give no range length, so the agent's 3 waits for one press.
    expect(cards[0].problems).toMatchObject([{ field: "params.range_bars", confirm: true, fix: { label: "Use 3" } }]);
    expect(cards[0].args.params).toMatchObject({ range_bars: 3, direction: "both", stop_type: "range", target_type: "r", target_value: 2, intraday: true });
    expect(cards[0].args.hours).toBe(NY_HOURS);
    expect(cards[0].notTested.join(" ")).toMatch(/high volati/);
  });
});

describe("a tool that refuses the same way twice", () => {
  it("is not asked again, and the desk says why", async () => {
    const { r, asked } = await ask([u(FIRST)], () => call("run_backtest", { market: "cme", symbol: "NQ", timeframe: "1m", template: "opening_range_breakout", params: { range_bars: [1, 3] } }));
    expect(asked).toBe(2);
    expect(r.ok && r.text).toMatch(/^\*\*Nothing ran\.\*\*/);
  });
});

describe("a search over several values", () => {
  it("has every setting the engine needs when the card is run", async () => {
    h.engine.lakeBars = vi.fn(async () => ({ columns: { open: [20000] }, rows: 1 }));
    h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
    h.db.oosLock = { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => ({ oosStart: new Date("2025-06-26") })) };
    const { cards, r } = await ask([u(FIRST.replace("target 2 times the risk", "test targets"))], () => call("run_backtest", {
      market: "cme", symbol: "NQ", timeframe: "1m", resample_minutes: 5, template: "opening_range_breakout", params: { range_bars: [1, 3] },
    }));
    expect(r.ok).toBe(true);
    expect(cards[0]?.args.params).toMatchObject({ range_bars: [1, 3], direction: "both", stop_type: "range", stop_value: 0, target_type: "none", target_value: 0, intraday: true });
  });
});
