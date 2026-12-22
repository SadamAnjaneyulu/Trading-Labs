import { describe, expect, it, vi } from "vitest";
import { droppedExit, liftParams, namedSetup, normalHours, rangeBars, readyToRun, setupRules } from "../research/setups";
import { NUDGE, runAgent } from "../ai";

/** The user's own message from the chat that failed: everything was in it and the agent asked for four turns. */
const ASKED = "Test a 15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk.";
const PARAMS = { range_bars: 3, direction: "both", stop_type: "range", stop_value: 0, target_type: "r", target_value: 2, intraday: true };

describe("a named setup in the user's words", () => {
  it("is a whole strategy: nothing left to ask", () => {
    expect(readyToRun(ASKED)).toBe(true);
    expect(rangeBars(ASKED, 5)).toEqual({ bars: 3, minutes: 15 });
    const rules = setupRules("opening_range_breakout", PARAMS, ASKED)!;
    expect(rules.entry).toContain("first 3 bars");
    expect(rules.exit).toBe("stop at the other side of the range, target 2 times the risk, closed at the session's end");
  });

  it("still counts after the user answers with a letter", () => {
    expect(setupRules("opening_range_breakout", PARAMS, `${ASKED}\nA\nA,A\n3`)?.exit).toBeTruthy();
  });

  it("does not make up an exit nobody gave, or one the template cannot express", () => {
    const bare = { ...PARAMS, stop_type: "none", target_type: "none" };
    expect(setupRules("opening_range_breakout", bare, "Test an opening range breakout on NIFTY 5m")?.exit).toBeNull();
    expect(setupRules("opening_range_breakout", PARAMS, "opening range breakout on NIFTY 5m with a trailing stop")?.exit).toBeNull();
    expect(setupRules("opening_range_breakout", PARAMS, "opening range breakout, exit after 30 minutes, stop 20 points")?.exit).toBeNull();
    expect(readyToRun("Test an opening range breakout on NIFTY 5 minute bars")).toBe(false);
  });

  it("is not read into a different idea", () => {
    expect(namedSetup("opening_range_breakout", "fade the opening range breakout")).toBe(false);
    expect(namedSetup("gap", "test a gap strategy")).toBe(false);
    expect(namedSetup("gap", "fade a 0.5% gap")).toBe(true);
    expect(namedSetup("ma_cross", "9 and 21 EMA cross")).toBe(false);
    expect(namedSetup("ma_cross", "20 and 50 moving average crossover")).toBe(true);
    expect(namedSetup("rsi_reversion", "buy when price is strong")).toBe(false);
    expect(setupRules("opening_range_breakout", PARAMS, "buy the first green candle")).toBeNull();
  });

  it("takes the latest range length, and says when it does not fit the bars", () => {
    expect(rangeBars(`${ASKED}\nnow a 30 minute opening range`, 5)).toEqual({ bars: 6, minutes: 30 });
    expect(rangeBars("opening range of 15 minutes", 5)).toEqual({ bars: 3, minutes: 15 });
    expect(rangeBars("ORB on 5 minute bars", 5)).toBeNull();
    expect(rangeBars("7 minute opening range", 5)).toHaveProperty("error");
  });

  it("does not let a stop or target the user gave be dropped", () => {
    expect(droppedExit({ ...PARAMS, stop_type: "none" }, ASKED)).toContain("stop_type");
    expect(droppedExit(PARAMS, ASKED)).toBeNull();
    expect(droppedExit({}, "no stop and no target, close at the end of the day")).toBeNull();
    // A follow up that takes one away must not be refused for ever.
    expect(droppedExit({}, "now remove the stop")).toBeNull();
    expect(droppedExit({}, `${ASKED}\nno stop, no target this time`)).toBeNull();
    for (const given of ["20 point stop", "1% stop loss, no target", "SL: 15 points"]) expect(droppedExit({}, given)).toContain("stop_type");
  });
});

describe("hours written loosely", () => {
  it("are read, not thrown back at the user", () => {
    for (const h of ["09:15-15:30", "9:15 to 15:30 IST", "09:15 - 15:30 (Asia/Kolkata)", "09:15-15:30 Asia/Kolkata"])
      expect(normalHours(h, "nse")).toBe("09:15-15:30 Asia/Kolkata");
    // Another market has no single zone, so none is made up.
    expect(normalHours("09:30-16:00", "cme")).toBe("09:30-16:00");
    expect(normalHours("the morning", "nse")).toBe("the morning");
  });
});

describe("a model that asks although the message holds the whole strategy", () => {
  const reply = (message: object) => new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }), { status: 200 });
  const call = { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "test_idea", arguments: "{}" } }] };

  it("is told once to run it, and does", async () => {
    const sent: string[] = [];
    const answers = [{ content: "Which entry wording? A or B?" }, call, { content: "Understood: ..." }];
    const fetcher = vi.fn(async (_u: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return reply(answers[sent.length - 1]);
    }) as unknown as typeof fetch;
    const run = vi.fn(async () => ({ forModel: "ok" }));
    const r = await runAgent([{ role: "user", content: ASKED }], { GROQ_API_KEY: "k" }, run, fetcher);
    expect(sent[1]).toContain(NUDGE.slice(0, 40));
    expect(run).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ ok: true, text: "Understood: ..." });
  });

  it("may still ask when something is missing", async () => {
    const fetcher = vi.fn(async () => reply({ content: "What closes the trade?" })) as unknown as typeof fetch;
    await runAgent([{ role: "user", content: "Test an opening range breakout on NIFTY 5 minute bars" }], { GROQ_API_KEY: "k" }, vi.fn(), fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("stops before the next request once the user presses Stop", async () => {
    let pressed = false;
    const fetcher = vi.fn(async () => reply(call)) as unknown as typeof fetch;
    const run = vi.fn(async () => { pressed = true; return { forModel: "ok" }; });
    const r = await runAgent([{ role: "user", content: ASKED }], { GROQ_API_KEY: "k" }, run, fetcher, undefined, undefined, async () => pressed);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ ok: false, error: "Stopped at your request.", steps: [{ tool: "test_idea", ok: true }] });
  });
});

describe("settings the model put in the wrong place", () => {
  it("reach the test, as the real model sent them three times before it got through", () => {
    const sent = { template: "opening_range_breakout", params: { range_bars: 3 }, stop_type: "range", stop_value: "1", intraday: "True", execution: { intrabar: "stop_first", target_type: "r", target_value: 2 } };
    expect((liftParams(sent) as { params: unknown }).params).toEqual({ range_bars: 3, stop_type: "range", stop_value: 1, intraday: true, target_type: "r", target_value: 2 });
  });
});
