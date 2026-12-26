import { describe, expect, it, vi } from "vitest";
import { optionsAsked, contradicted, statedSettings, droppedExit, liftParams, namedSetup, normalHours, rangeBars, readyToRun, setupRules, bandPlan, statedParams } from "../research/setups";
import { NUDGE, NUDGE_CARD, runAgent } from "../agent";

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
  // A word the desk does not know keeps the rule with the model.
  const LOOSE = `${ASKED} carefully`;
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
    const r = await runAgent([{ role: "user", content: LOOSE }], { GROQ_API_KEY: "k" }, run, fetcher);
    expect(sent[1]).toContain(NUDGE.slice(0, 40));
    expect(run).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ ok: true, text: "Understood: ..." });
  });

  it("is told that gaps go on the card when something is missing", async () => {
    const fetcher = vi.fn(async () => reply({ content: "What closes the trade?" })) as unknown as typeof fetch;
    await runAgent([{ role: "user", content: "Test an opening range breakout on NIFTY 5 minute bars" }], { GROQ_API_KEY: "k" }, vi.fn(), fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String((vi.mocked(fetcher).mock.calls[1][1] as RequestInit).body)).toContain(NUDGE_CARD.slice(0, 60));
  });

  it("may still ask about a message that names no setup or only wants an explanation", async () => {
    for (const content of ["Test a strategy on Nifty 5 minute bars", "What is an opening range breakout?"]) {
      const fetcher = vi.fn(async () => reply({ content: "Which one do you mean?" })) as unknown as typeof fetch;
      await runAgent([{ role: "user", content }], { GROQ_API_KEY: "k" }, vi.fn(), fetcher);
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it("stops before the next request once the user presses Stop", async () => {
    let pressed = false;
    const fetcher = vi.fn(async () => reply(call)) as unknown as typeof fetch;
    const run = vi.fn(async () => { pressed = true; return { forModel: "ok" }; });
    const r = await runAgent([{ role: "user", content: LOOSE }], { GROQ_API_KEY: "k" }, run, fetcher, undefined, undefined, async () => pressed);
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

describe("settings that are not what the user typed", () => {
  const p = { direction: "long", stop_type: "points", stop_value: 30, target_type: "none", target_value: 0, intraday: true };

  it("refuses another side, holding rule, stop or target", () => {
    const words = "20/50 moving average cross on NIFTY 5m, long only, intraday, square off at day end, stop 30 points";
    expect(contradicted(p, words)).toBeNull();
    expect(contradicted({ ...p, direction: "both", intraday: false, stop_value: 3 }, words)).toMatch(/long only.*overnight to false.*stop_value to 30/);
    expect(contradicted({ ...p, target_type: "points", target_value: 2 }, "long only, target 2 times the risk")).toMatch(/target_type to r and target_value to 2/);
    expect(contradicted(p, "short only")).toMatch(/short only/);
    expect(contradicted({ ...p, stop_type: "pct", stop_value: 1 }, "1% stop")).toBeNull();
    expect(contradicted(p, "stop at the other side of the range")).toMatch(/stop_type to range/);
    expect(contradicted(p, "stop at the other side, target 2x")).toMatch(/stop_type to range.*target_type to r/);
    expect(contradicted({ ...p, intraday: false }, "hold it overnight as a swing trade")).toBeNull();
    expect(contradicted({ ...p, target_type: "points", target_value: 100 }, "risk reward 1:2")).toMatch(/target_type to r/);
  });

  it("lets a later message change the rule", () => {
    expect(contradicted({ ...p, stop_value: 40 }, "stop 30 points\nchange the stop to 40 points")).toBeNull();
    expect(contradicted({ ...p, direction: "both" }, "long only\nactually test both directions")).toBeNull();
    expect(contradicted({ ...p, stop_type: "none", stop_value: 0 }, "stop 30 points\nnow remove the stop")).toBeNull();
  });

  it("does not read a rule into words that are not one", () => {
    for (const words of [
      "buy the breakout and sell only at the close", "the price closes above yesterday's session close", "use intraday charges", "only short term moves matter",
      "not long only", "stop after 2 losses", "a swing high breakout", "break of the previous intraday high",
      "go long only when RSI is under 30, short only when it is over 70", "long only above VWAP\nshort only below VWAP", "only short period average matters", "break of swing structure", "square off on the opposite cross", "square off when price breaks the previous day low",
    ]) expect(statedSettings(words)).toEqual({});
    for (const words of ["don't hold overnight", "square off at 3:15", "square-off at end of day", "at day end square off", "square off by market close"])
      expect(statedSettings(words), words).toEqual({ intraday: true });
    expect(contradicted({ ...p, stop_type: "range", stop_value: 0, target_type: "points", target_value: 50 }, "target 50 points stop at the other side of the range")).toBeNull();
    expect(contradicted({ ...p, stop_value: 20, target_type: "points", target_value: 50 }, "target 50 points stop 20 points")).toBeNull();
    expect(contradicted({ ...p, stop_value: 30 }, "stop 30 points, move the stop to 5 points after 20 points of profit")).toBeNull();
  });
});

describe("an option trade", () => {
  it("is seen in the words traders use for one", () => {
    for (const words of ["sell an ATM straddle on NIFTY at 9:20", "buy 22500 CE on a breakout", "banknifty option selling strategy", "short strangle, weekly", "buy a put when RSI crosses 70", "iron condor on expiry day"])
      expect(optionsAsked(words), words).toBe(true);
  });

  it("is not read into a rule that has none", () => {
    for (const words of ["give me some options for the exit", "my strike rate is 60%", "buy the breakout and put a stop 30 points away", "test the opening range breakout on the NIFTY index", "sell when price closes below the call auction high", "buy the call auction breakout", "exit when price strikes the upper band"])
      expect(optionsAsked(words), words).toBe(false);
  });

  it("lets the user move on to the index", () => {
    expect(optionsAsked("sell a straddle on NIFTY\nok test it on the index instead: 15 minute breakout")).toBe(false);
    expect(optionsAsked("test it on the index\nno, sell a straddle")).toBe(true);
    expect(optionsAsked("backtest index options buying on a breakout")).toBe(true);
  });
});

describe("a band fade read without a model", () => {
  const rule = "Test Nifty and Bank Nifty, fade the 2 SD bands, sl 50 points from the band and tp is mid of the band";

  it("asks for the bar size once, and takes the answer", () => {
    expect(bandPlan([rule])?.ask).toContain("B) 15 minute");
    expect(bandPlan([rule, "B"])?.calls.map((c) => [c.symbol, c.timeframe])).toEqual([["NIFTY", "15m"], ["BANKNIFTY", "15m"]]);
    expect(bandPlan([rule, "A"])?.calls[0].timeframe).toBe("5m");
    expect(bandPlan([`${rule} on 3 min bars`])?.ask).toBeUndefined();
  });

  it("leaves anything it does not fully understand to the model", () => {
    for (const extra of [" only after 10:00", " with an RSI filter", " when volume is high", " and trail the stop"])
      expect(bandPlan([rule + extra])).toBeNull();
    expect(bandPlan([rule, "change the stop to 80"])).toBeNull();
    expect(bandPlan([rule.replace("tp is mid of the band", "target 100 points")])).toBeNull();
  });
});

describe("numbers the desk reads itself", () => {
  it("takes averages, a gap and clock times from plain words", () => {
    expect(statedParams("ma_cross", "a 20 and 50 moving average cross, long only", 15).params).toMatchObject({ fast: 20, slow: 50, direction: "long" });
    expect(statedParams("gap", "Fade a 0.5% gap, stop 1%", 5).params).toMatchObject({ gap_pct: 0.5, mode: "fade", stop_value: 1 });
    expect(statedParams("time_slot", "Buy Nifty at 10:00 and exit at 15:00", 5).params).toEqual({ entry_time: "10:00", hold_bars: 60, direction: "long" });
  });
  it("leaves out what is not plain", () => {
    for (const words of ["Buy at 10:00, hours 09:15-15:30, exit at 15:00", "Buy at 15:00 and exit at 10:00", "Buy at 10:02 and exit at 15:00"])
      expect(statedParams("time_slot", words, 5).params).not.toHaveProperty("hold_bars");
    expect(statedParams("gap", "gap trade, follow or fade a 1% gap", 5).params).not.toHaveProperty("mode");
  });
});
