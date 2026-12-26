import { describe, expect, it, vi } from "vitest";
import { codeAnswer, FROM_RUNS, guard, looksLikeResult, NO_RUN, UNCHECKED } from "../answer";
import { testedNew } from "../agentHistory";
import { CARD_TEXT } from "../card";
import { evidence } from "../evidence";
import { ownMessages } from "../pasted";
import { checkExecution } from "../research/executionSource";
import { wantsMidTarget } from "../research/setups";
import { runAgent, type AgentStep } from "../agent";

/** The shape of the chat that failed: a band rule, then tables no run produced. */
const asked = "Test this on Nifty, Sensex and Bank Nifty: build their own 2SD band, take the opposite of a touch, sl 50 points from the band and tp is the mid of the band";
const invented = "## Result\n| Symbol | Trades | Win rate | Sharpe | Return |\n|---|---|---|---|---|\n| NIFTY | 1,234 | 48.6% | 0.34 | 12.5% |\n\nNifty was good.";
const ran: AgentStep = {
  tool: "run_backtest", ok: true, runId: "r1", args: { symbol: "NIFTY", timeframe: "1m", template: "band_fade" },
  result: {
    rows: [
      { params: { stop_value: 50, mult: 2 }, metrics: { total_trades: 670, win_rate: 31.2, profit_factor: 0.6, sharpe: -10.43, return_pct: -187.2, max_drawdown_pct: 190.1, trades_per_day: 3.1 } },
      { params: { stop_value: 100, mult: 2 }, metrics: { total_trades: 640, win_rate: 35, profit_factor: 0.7, sharpe: -8.1, return_pct: -150, max_drawdown_pct: 155, trades_per_day: 2.9 } },
    ],
    execution: { cost_per_contract: 990, slippage_points: 0.1, point_value: 65, fee_pct: 0 }, first_session: "2023-12-26", last_session: "2024-11-14",
  },
} as AgentStep;

describe("result numbers reach the user only from code", () => {
  it("replaces the model's tables with the run's own after a test", () => {
    const shown = guard(invented, [ran], [], [asked]);
    expect(shown.startsWith(FROM_RUNS)).toBe(true);
    expect(shown).toContain("-10.43");
    expect(shown).not.toContain("1,234");
    expect(shown).not.toContain("Nifty was good");
  });
  it("lists every row and does not call the best one proof", () => {
    const shown = codeAnswer([ran])!;
    expect(shown).toContain("670");
    expect(shown).toContain("640");
    expect(shown).toContain("picked from 2 versions");
  });
  it("blocks tables and claims when no test ran", () => {
    expect(guard(invented, [], [], [asked])).toBe(NO_RUN);
    expect(guard("Sharpe is about 1.8 on Sensex.", [], [], [asked])).toBe(NO_RUN);
    expect(guard("A 27 row grid gave a win rate of 62%.", [], [], [asked])).toBe(NO_RUN);
  });
  it("lets ordinary words through, and numbers the user or a tool gave", () => {
    for (const text of ["Which stop do you want, 50 or 100 points?", "A Sharpe ratio measures return for risk.", "I will test a 2SD band with a 50 point stop."]) expect(guard(text, [], [], [asked])).toBe(text);
    expect(guard("The win rate was 41.5%.", [], ["win rate 41.5%"], [])).toBe("The win rate was 41.5%.");
  });
  it("removes a study summary with a number the study did not send", () => {
    const study = { tool: "time_of_day_profile", ok: true, args: {} } as AgentStep;
    expect(guard("The 10:00 slot averaged 0.042% over 700 days.", [study], ["10:00 mean 0.042% days 700"], [])).toContain("0.042%");
    expect(guard("The 10:00 slot averaged 0.9%.", [study], ["10:00 mean 0.042%"], [])).toBe(UNCHECKED);
  });
  it("stops streaming words that look like a result", () => {
    expect(looksLikeResult("| Symbol | Trades |\n|---|---|")).toBe(true);
    expect(looksLikeResult("Which stop do you want?")).toBe(false);
  });
});

describe("a pasted answer is not the user's words", () => {
  const reply = `Understood: you want the band rule on all three indices with costs of Rs 990, a fee of 0.1% and dates from 2024-01-01 to 2024-12-31. ${"The rule fades a touch of the band. ".repeat(6)}`;
  it("drops it and keeps what the user typed", () => {
    const chat = [{ role: "user", content: asked }, { role: "assistant", content: reply }, { role: "user", content: reply }, { role: "user", content: "A" }];
    expect(ownMessages(chat)).toEqual([asked, "A"]);
  });
  it("keeps a long message of the user's own", () => {
    const long = `${asked}. ${"I want this tested properly on each index. ".repeat(5)}`;
    expect(ownMessages([{ role: "assistant", content: "Ready." }, { role: "user", content: long }])).toEqual([long]);
  });
});

describe("a middle band target", () => {
  it("is read from the user's words until they give a size", () => {
    expect(wantsMidTarget(asked)).toBe(true);
    expect(wantsMidTarget(`${asked}. Now make the target 30 points`)).toBe(false);
  });
});

/** The failed chat replayed: a model that writes its own tables, with and without a test behind them. */
describe("the agent never shows the model's own results", () => {
  const reply = (message: object) => new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }), { status: 200 });
  const model = (...answers: object[]) => {
    let i = 0;
    return vi.fn(async () => reply(answers[Math.min(i++, answers.length - 1)])) as unknown as typeof fetch;
  };
  const say = async (words: string, fetcher: typeof fetch, run = vi.fn()) => {
    const r = await runAgent([{ role: "user", content: words }], { GROQ_API_KEY: "k" }, run, fetcher);
    if (!r.ok) throw new Error(r.error);
    return r.text;
  };

  it("when nothing ran", async () => {
    const text = await say("Is this strategy good?", model({ content: invented }));
    expect(text).toBe(NO_RUN);
  });
  it("when the grid failed and the model invented it anyway", async () => {
    const run = vi.fn(async () => { throw new Error("No bars for that market, symbol, timeframe and date range."); });
    const call = { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "run_backtest", arguments: "{}" } }] };
    const text = await say("Optimise it on Nifty", model(call, { content: invented }), run);
    expect(text).not.toContain("1,234");
    expect(text).not.toContain("0.34");
  });
  it("when a test ran and the model wrote other numbers", async () => {
    const run = vi.fn(async () => ({ forModel: "ran", forUser: ran.result, runId: "r1" }));
    const call = { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "run_backtest", arguments: JSON.stringify(ran.args) } }] };
    const text = await say("Optimise it on Nifty", model(call, { content: invented }), run);
    expect(text).toContain("-10.43");
    expect(text).not.toContain("1,234");
  });
});

describe("Bank Nifty's lot", () => {
  it("is 30, and 65 is refused", () => {
    expect(checkExecution("BANKNIFTY", { point_value: 65 }, null)).toHaveProperty("error");
    expect(checkExecution("BANKNIFTY", { point_value: 30 }, null)).toHaveProperty("sources");
  });
});

describe("a drafted card", () => {
  it("is not a test, and ends the answer without the model adding to it", async () => {
    const card = { kind: "card", id: "c1", tool: "test_idea", args: {}, words: "", rows: [], notTested: [] };
    const call = { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "test_idea", arguments: "{}" } }] };
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: call, finish_reason: "tool_calls" }] }), { status: 200 }));
    const r = await runAgent([{ role: "user", content: "test my rule" }], { GROQ_API_KEY: "k" }, vi.fn(async () => ({ forModel: "drafted", forUser: card })), fetcher as unknown as typeof fetch);
    expect(r).toMatchObject({ ok: true, text: CARD_TEXT });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(evidence(r.steps).kind).toBe("untested");
    expect(testedNew(r.steps)).toBe(false);
  });
});

describe("market facts from the model's memory", () => {
  it("marks numbers no tool, user or page gave", async () => {
    const { guard } = await import("../answer");
    const text = "Nifty's average daily range is about 1.1% and it trades near 24500 most days.";
    const out = guard(text, [], [], ["what is the daily range of nifty"]);
    expect(out).toMatch(/^\*\*Not checked:\*\* 1\.1%, 24500 come from the model's general knowledge/);
    expect(out).toContain(text);
  });
  it("leaves alone numbers a tool gave, a cited page, and a question back", async () => {
    const { guard } = await import("../answer");
    expect(guard("The range was 1.1% on average.", [{ tool: "series_stats", args: {}, ok: true, result: {} }], ["average range 1.1%"], [])).not.toMatch(/Not checked/);
    expect(guard("NSE lists the lot as 75 from 2.5% notice (https://www.nseindia.com/x).", [], [], [])).not.toMatch(/Not checked/);
    expect(guard("Should the stop be 0.5% or 1.5%?", [], [], [])).not.toMatch(/Not checked/);
  });
});
