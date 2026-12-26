import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ engine: {} as Record<string, unknown>, db: {} as Record<string, unknown>, rows: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));

import { stepsNote } from "../agentHistory";
import { makeToolRunner } from "../agentTools";
import { FROM_WORDS, MODELS_DOWN, runAgent, type AgentReply, type AgentStep, type ChatMessage } from "../agent";
import { isCard, type Card } from "../card";
import { chatAccess } from "../runAccess";

/** The whole path of one question with the real tools and a stand-in for the model. */
type Turn = { role: "user" | "assistant"; content: string; steps?: AgentStep[] };
const say = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });
const call = (args: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "test_idea", arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }), { status: 200 });
async function ask(turns: Turn[], ...answers: (() => Response)[]): Promise<{ r: AgentReply; cards: Card[]; asked: number }> {
  h.rows = turns.filter((t) => t.role === "assistant").reverse().map((t) => ({ steps: t.steps ?? [], tested: false }));
  const saved = turns.map((t) => ({ role: t.role, content: t.content, note: stepsNote(t.steps ?? []) }));
  const history: ChatMessage[] = saved.map((m) => ({ role: m.role, content: m.note ? `${m.content}\n${m.note}` : m.content }));
  let n = 0;
  const fetcher = vi.fn(async () => answers[Math.min(n++, answers.length - 1)]()) as unknown as typeof fetch;
  const r = await runAgent(history, { GROQ_API_KEY: "k" }, makeToolRunner("u", chatAccess(saved), "chat"), fetcher, undefined, async () => {});
  return { r, cards: r.steps.flatMap((s) => (isCard(s.result) ? [s.result] : [])), asked: n };
}
const u = (content: string): Turn => ({ role: "user", content });
const down = () => new Response("{}", { status: 500 });
const RULE = "Test an opening range breakout on nifty 5 minute bars, 15 minute range, stop at the other side of the range, target 2x the stop";
/** A word the desk does not know keeps the rule with the model. */
const LOOSE = `${RULE} carefully`;

beforeEach(() => {
  h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  h.db.chatMessage = { findMany: vi.fn(async () => h.rows) };
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [["nse", "NIFTY"], ["nse", "BANKNIFTY"], ["bse", "SENSEX"]].map(([market, symbol]) => ({ market, symbol, timeframe: "1m" })), options: [] }));
  h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: {}, code_sha256: "" }));
});

describe("a card always comes", () => {
  it("one for each index the user named, though the model sent one", async () => {
    const { cards } = await ask([u(RULE.replace("nifty", "nifty, banknifty and sensex"))],
      () => call({ market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { range_bars: 3, stop_type: "range", target_type: "r", target_value: 2 } }), () => say("Check the cards."));
    expect(cards.map((c) => c.args.symbol)).toEqual(["NIFTY", "BANKNIFTY", "SENSEX"]);
    expect(cards.flatMap((c) => c.problems)).toEqual([]);
  });
  it("when every model is down", async () => {
    const { r, cards } = await ask([u(LOOSE)], down);
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining(MODELS_DOWN) });
    expect(cards).toMatchObject([{ args: { symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { range_bars: 3, stop_type: "range", target_type: "r", target_value: 2 } }, problems: [] }]);
  });
  it("when the model keeps asking what the user already said", async () => {
    const { r, cards } = await ask([u(LOOSE)], () => say("Which option do you prefer, A or B?"));
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining(FROM_WORDS) });
    expect(cards).toHaveLength(1);
  });
  it("with no model call at all when the words are the whole rule", async () => {
    const { r, cards, asked } = await ask([u(RULE.replace("nifty", "nifty and sensex"))], down);
    expect(asked).toBe(0);
    expect(r).toMatchObject({ ok: true, providers: [], text: expect.stringContaining(FROM_WORDS) });
    expect(cards.map((c) => [c.args.symbol, c.problems, (c.args.params as { intraday: boolean }).intraday])).toEqual([["NIFTY", [], true], ["SENSEX", [], true]]);
  });
  it("when the model types its call as text and starts nothing", async () => {
    const { cards, asked } = await ask([u(LOOSE)], () => say('{"template":"opening_range_breakout","symbol":"NIFTY"}'));
    expect([asked, cards.length]).toEqual([2, 1]);
  });
  it("from the option the user picked", async () => {
    const { cards } = await ask([u("Test an opening range breakout on Nifty"), { role: "assistant", content: "Which bar size and range? A) 5 minute bars, 15 minute range (recommended) B) 15 minute bars, 30 minute range" }, u("A")],
      () => call({ market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: { range_bars: 15, direction: "both" } }));
    expect(cards[0].args).toMatchObject({ timeframe: "5m", params: { range_bars: 3 } });
  });
  it("but not for a question that is no test", async () => {
    const { r, cards } = await ask([u("How is the weather in the market today?")], down);
    expect(r.ok).toBe(false);
    expect(cards).toEqual([]);
  });
});

describe("a small change to an open card", () => {
  it("changes that field on it and asks no model", async () => {
    const first = await ask([u(RULE)], down);
    const { cards, asked } = await ask([u(RULE), { role: "assistant", content: "Check the card.", steps: first.r.steps }, u("make the target 3x")], down);
    expect(asked).toBe(0);
    expect(cards).toHaveLength(1);
    expect(cards[0].args.params).toMatchObject({ range_bars: 3, stop_type: "range", target_value: 3 });
    expect(cards[0].changes).toEqual([expect.stringMatching(/2 to 3/)]);
  });
  it("takes a size with no unit as the unit on the card, and asks on the card when it has none", async () => {
    const points = RULE.replace("stop at the other side of the range", "stop 50 points");
    for (const [rule, value, problems] of [[points, 40, 0], [RULE, undefined, 1]] as const) {
      const first = await ask([u(rule)], down);
      const { cards, asked } = await ask([u(rule), { role: "assistant", content: "Check the card.", steps: first.r.steps }, u("make the stop 40")], down);
      expect(asked).toBe(0);
      expect(cards[0].problems).toHaveLength(problems);
      if (value) expect(cards[0].args.params).toMatchObject({ stop_type: "points", stop_value: value });
      else expect(cards[0].problems![0].text).toBe("Is the stop 40 points or 40 percent?");
    }
  });
  it("changes all three cards when there are three", async () => {
    const three = RULE.replace("nifty", "nifty, banknifty and sensex");
    const first = await ask([u(three)], down);
    expect(first.cards).toHaveLength(3);
    const { cards } = await ask([u(three), { role: "assistant", content: "Check the cards.", steps: first.r.steps }, u("make the stop 40 points")], down);
    expect(cards.map((c) => [c.args.symbol, (c.args.params as { stop_value: number }).stop_value])).toEqual([["NIFTY", 40], ["BANKNIFTY", 40], ["SENSEX", 40]]);
  });
});

describe("when a test is refused", () => {
  it("the desk gives the reason, not the model", async () => {
    const { r } = await ask([u("Buy options on nifty when RSI is low and test it")],
      () => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "run_backtest", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }), { status: 200 }),
      () => say("The server refused because your point value of 7 is too small for the exchange."));
    expect(r.ok && r.text).toMatch(/^\*\*Nothing ran\.\*\*/);
    expect(r.ok && r.text).not.toContain("exchange");
  });
});
