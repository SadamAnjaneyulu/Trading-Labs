import { describe, expect, it } from "vitest";
import { cleanArgs } from "../agentArgs";
import { draftSent } from "../draft";
import { slotSaid } from "../studyAsk";
import { wholeRule } from "../wholeRule";

const ORB = "Test a 15 minute opening range breakout on Nifty 5 minute bars, long only, 50 point stop, 100 point target";

describe("wholeRule", () => {
  it.each([
    [ORB, "opening_range_breakout"],
    ["Test a 20 and 50 moving average cross on Nifty 15 minute bars, long only", "ma_cross"],
    ["Fade a 0.5% gap on Bank Nifty 5 minute bars, stop 1%, exit at the close", "gap"],
    ["Buy Nifty at 10:00 and exit at 15:00 every day on 5 minute bars. Test it.", "time_slot"],
    ["Test RSI 14 mean reversion on Nifty 15 minute bars: buy below 30, exit at 50, stop 1 percent", "rsi_reversion"],
  ])("takes a rule typed out in full: %s", (words, rule) => expect(wholeRule(words)).toBe(rule));

  it.each([
    ["a filter", `${ORB}, above the 200 EMA`], ["a condition", `${ORB} only on trending mornings`], ["dates", `${ORB} for the past 3 years`], ["a cost", `${ORB}, brokerage 40`],
    ["a number it cannot place", `${ORB}, 3`], ["no bar size", "Test a 15 minute opening range breakout on Nifty, 50 point stop"], ["no exit", "Test a 15 minute opening range breakout on Nifty 5 minute bars"],
    ["no instrument", ORB.replace("on Nifty ", "")], ["a side it did not read", ORB.replace("long only", "short")], ["no stop", `${ORB}. No stop`],
    ["two rules", `${ORB} and fade a 1% gap`], ["a loose number on an RSI rule", "RSI 14 reversion on Nifty 15 minute bars, long only, buy below 30, exit at 50, 9"], ["a sell that may be an exit or a short", "RSI 14 reversion on Nifty 15 minute bars, buy below 30, sell above 70, exit at 50"],
    ["a close it did not read", "Test a 20 and 50 moving average cross on Nifty 15 minute bars, close session"],
  ])("leaves the rest to a model: %s", (_why, words) => expect(wholeRule(words)).toBeNull());
});

describe("a day trade", () => {
  const sent = { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", overnight: true, params: { range_bars: 3, intraday: false } };
  const holds = (words: string) => draftSent(sent, { words }).args.params.intraday;
  it("closes the same day unless the user speaks of holding", () => {
    expect(holds(ORB)).toBe(true);
    expect(holds(`${ORB}, exit the next morning`)).toBe(false);
  });
});

describe("cleanArgs", () => {
  it("uses stored names, keeps a perpetual's market, and drops nulls", () => {
    expect(cleanArgs("series_stats", { market: "nse", symbol: "NIFTY_BANK", end: null }, "")).toEqual({ market: "nse", symbol: "BANKNIFTY" });
    expect(cleanArgs("series_stats", { market: "binance-perp", symbol: "BTC" }, "")).toEqual({ market: "binance-perp", symbol: "BTCUSDT" });
    expect(cleanArgs("series_stats", { market: "nse", symbol: "NIFTY_FUT_2026-12-31" }, "")).toEqual({ market: "nse", symbol: "NIFTY_FUT_2026-12-31" });
    expect(cleanArgs("submit_job", { tool: "compare_series", args: { symbol: "SENSEX", market: "nse", end: null } }, "")).toEqual({ tool: "compare_series", args: { symbol: "SENSEX", market: "bse" } });
  });
  it("keeps null where it turns a gate off, and unreadable arguments", () => {
    expect(cleanArgs("set_gates", { pbo: null }, "")).toEqual({ pbo: null });
    expect(cleanArgs("test_idea", null, "")).toBeNull();
  });
  it("reads the slot length only when the words give one", () => {
    expect(["returns every 5 minutes from 9:15", "btc 5min retruns", "15 minute bars", "5 minute returns and 15 minute returns", "every 30 min of 5 minute returns"].map(slotSaid)).toEqual([5, 5, null, null, 30]);
  });
});
