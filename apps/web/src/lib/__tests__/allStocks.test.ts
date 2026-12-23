import { describe, expect, it, vi } from "vitest";
import { runAgent } from "../ai";
import { allStocksCall } from "../research/setups";

// Word for word what the user typed, typos and all.
const ASK = "I want you to find edge in the 1045 indian stocks I mean I wanna test the Opening range Breakout Stratergy entry will be 15min breakout and exit will be target of 2x of sl and sl is oppsite side of breakout 15min.I think we have 5 years of data of each stock dived them into sectors and also In sample and Out of Sample and work";
const SHORT = "Test the 15 minute opening range breakout on all stocks. Entry on a 5 minute close outside the range, stop at the other side, target 2x the stop.";
const CALL = {
  market: "nse", symbol: "ALL", timeframe: "5m", template: "opening_range_breakout",
  params: { range_bars: 3, direction: "both", stop_type: "range", target_type: "r", target_value: 2, intraday: true },
};

describe("all stocks breakout read from the user's words", () => {
  it("reads the whole rule, alone or after a bare 'all stocks'", () => {
    expect(allStocksCall([ASK])).toEqual(CALL);
    expect(allStocksCall([SHORT])).toEqual(CALL);
    expect(allStocksCall([ASK, "All stocks"])).toEqual(CALL);
    expect(allStocksCall([ASK, "Bulk test on all"])).toEqual(CALL);
    expect(allStocksCall([`${SHORT} Long only.`])?.params.direction).toBe("long");
    expect(allStocksCall([SHORT.replace("15 minute opening", "30 minute opening")])?.params.range_bars).toBe(6);
  });

  it("leaves to the model anything it cannot carry whole", () => {
    for (const extra of ["Only when volume is high.", "Since 2024.", "Use a trailing stop.", "Include 0.1% slippage.", "Only Nifty 50 stocks.", "Hold overnight."])
      expect(allStocksCall([`${SHORT} ${extra}`]), extra).toBeNull();
    expect(allStocksCall(["Test the 15 minute opening range breakout on all stocks"])).toBeNull();   // no exit given
    expect(allStocksCall([SHORT.replace("all stocks", "RELIANCE")])).toBeNull();
    expect(allStocksCall([ASK, "what did all stocks show?"])).toBeNull();
    expect(allStocksCall(["All stocks"])).toBeNull();
  });

  it("starts the test without asking any model", async () => {
    const fetcher = vi.fn(), tool = vi.fn(async () => ({ forModel: "Started", forUser: { kind: "universe", id: "r1" }, runId: "r1" }));
    const r = await runAgent([{ role: "user", content: ASK }], {}, tool, fetcher as never);
    expect(tool).toHaveBeenCalledWith("test_idea", CALL);
    expect(fetcher).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, providers: [], steps: [{ ok: true, runId: "r1" }] });
    if (r.ok) expect(r.text).toContain("09:15 to 09:30");
  });

  it("says why when the test cannot start", async () => {
    const r = await runAgent([{ role: "user", content: ASK }], {}, vi.fn(async () => { throw new Error("Bulk runs need a token."); }));
    expect(r.ok && r.text).toContain("did not start.** Bulk runs need a token.");
  });
});
