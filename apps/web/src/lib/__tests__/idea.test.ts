import { describe, expect, it } from "vitest";
import { indiaFee } from "../baseCosts";
import { barLimit, barMinutes, costProbes, defaultDates, fillExecution, fillTemplate, ignoredCosts, oneVersion, resolveSeries, type FilledExecution } from "../research/idea";
import type { TradePair } from "../research/lookahead";

const stored = [{ market: "nse", symbol: "NIFTY", timeframe: "1m" }, { market: "nse", symbol: "RELIANCE", timeframe: "1m" }, { market: "cme", symbol: "MNQ", timeframe: "5m" }];

describe("the series behind an idea", () => {
  it("builds the asked bar size from stored bars", () => {
    expect(resolveSeries({ market: "NSE", symbol: "nifty", timeframe: "15m" }, stored)).toEqual({ market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 15, hours: "09:15-15:30 Asia/Kolkata" });
    expect(resolveSeries({ market: "cme", symbol: "MNQ", timeframe: "5m" }, stored)).toEqual({ market: "cme", symbol: "MNQ", timeframe: "5m" });
    // The market written twice, as nse/nse/NIFTY, is read once.
    expect(resolveSeries({ market: "cme", symbol: "cme/MNQ", timeframe: "5m" }, stored)).toEqual({ market: "cme", symbol: "MNQ", timeframe: "5m" });
    expect(resolveSeries({ market: "cme", symbol: "MNQ", timeframe: "2m" }, stored)).toHaveProperty("error");
    // Crypto is stored as Coinbase names it; any way of writing the pair finds it.
    const coins = ["1m", "1h", "1d"].map((timeframe) => ({ market: "coinbase", symbol: "BTC-USD", timeframe }));
    expect(resolveSeries({ market: "coinbase", symbol: "btc/usdt", timeframe: "10m" }, coins)).toEqual({ market: "coinbase", symbol: "BTC-USD", timeframe: "1m", resample_minutes: 10 });
    expect(resolveSeries({ market: "coinbase", symbol: "BTCUSD", timeframe: "4h" }, coins)).toEqual({ market: "coinbase", symbol: "BTC-USD", timeframe: "1h", resample_minutes: 240 });
    expect(resolveSeries({ market: "coinbase", symbol: "BTC", timeframe: "1h" }, coins)).toEqual({ market: "coinbase", symbol: "BTC-USD", timeframe: "1h" });
    expect(resolveSeries({ market: "coinbase", symbol: "BNB", timeframe: "1h" }, coins)).toHaveProperty("error");
  });
  it("reads bar sizes the way people write them", () => {
    expect(["15m", "15min", "2h", "1d", "1w", "0m"].map(barMinutes)).toEqual([15, 15, 120, 1440, null, null]);
  });
  it("downloads no more crypto than the test can use, on both sides of a fixed split", () => {
    const now = Date.parse("2026-12-22T00:00:00Z"), s = { market: "coinbase", symbol: "BTC-USD", timeframe: "5m" };
    expect(defaultDates(s, 288 * 100, null, now)).toEqual({ start: "2026-09-13" });
    expect(defaultDates(s, 288 * 100, "2026-06-01", now)).toEqual({ start: "2026-03-23", end: "2026-07-02" });
    expect(defaultDates({ market: "nse", symbol: "NIFTY", timeframe: "1m" }, 1000, null, now)).toEqual({});
  });
});

describe("settings nobody gave", () => {
  it("uses the best source and names it", () => {
    const saved = { pointValue: null, contracts: 2, costPerContract: 3, slippagePoints: null, capital: null, intrabar: null };
    const { execution, sources } = fillExecution("cme", "MNQ", { slippage_points: 1 }, saved, 20_000);
    expect(execution).toEqual({ point_value: 2, contracts: 2, cost_per_contract: 3, slippage_points: 1, intrabar: "stop_first", capital: 80_000, days_per_year: 252, fee_pct: 0 });
    expect(sources).toMatchObject({ point_value: "published base cost", contracts: "saved instrument", cost_per_contract: "saved instrument", slippage_points: "given in the request", capital: "default" });
  });
  it("charges crypto and Indian shares the published percentage, and says when no cost is known", () => {
    expect(fillExecution("coinbase", "BTC-USD", {}, null, 50_000)).toMatchObject({ execution: { fee_pct: 0.1, days_per_year: 365, capital: 50_000, slippage_points: 5 }, sources: { fee_pct: "published exchange fee" } });
    expect(fillExecution("nse", "RELIANCE", {}, null, 1400, true).execution.fee_pct).toBe(0.111);
    expect(fillExecution("nse", "RELIANCE", {}, null, 1400, false).execution.fee_pct).toBe(0.053);
    expect(fillExecution("nse", "FINNIFTY", {}, null, 50_000).execution).toMatchObject({ fee_pct: 0.03, cost_per_contract: 0 });
    expect(fillExecution("nse", "RELIANCE", { cost_per_contract: 1 }, null, 1400).execution.fee_pct).toBe(0);
    expect(fillExecution("fx", "EURUSD", {}, null, 1.1).sources.cost_per_contract).toBe("no published cost, so before costs");
  });
});

describe("costs in AI written code", () => {
  const ex: FilledExecution = { point_value: 1, contracts: 2, cost_per_contract: 0, slippage_points: 1, intrabar: "stop_first", capital: 1, days_per_year: 365, fee_pct: 0.1 };
  const t = (...p: number[]): TradePair[] => p.map((x, i) => [`2024-01-0${i + 1}`, x]);
  it("passes code that pays them and names each one that is missing", () => {
    expect(costProbes(ex, 1000).map((p) => p.name)).toEqual(["cost", "slippage", "fee"]);
    expect(costProbes({ ...ex, fee_pct: 0 }, 1000).map((p) => p.name)).toEqual(["cost", "slippage"]);
    const base = t(10, 10);
    expect(ignoredCosts(base, { cost: t(8, 8), slippage: t(8, 8), fee: t(8, 8) }, ex, 1000)).toBeNull();
    expect(ignoredCosts(base, { cost: t(8, 8), slippage: t(8, 8), fee: t(9, 9) }, ex, 1000)).toContain("fee_pct");
    expect(ignoredCosts(base, { cost: base, slippage: base, fee: t(8, 8) }, ex, 1000)).toMatch(/cost_per_contract.*slippage_points/);
    expect(ignoredCosts([], {}, ex, 1000)).toBeNull();
  });
  it("takes one version of the code's own settings", () => {
    expect(oneVersion({ n: 5, k: 1 }, { n: 7 })).toEqual({ params: { n: 7, k: 1 } });
    expect(oneVersion({ n: 5 }, { m: 7 })).toHaveProperty("error");
  });
});

describe("fillTemplate", () => {
  it("reads an exit nobody mentioned as no exit, and says so", () => {
    expect(fillTemplate("ma_cross", { fast: 5, slow: 20 }, true)).toEqual({
      params: { fast: 5, slow: 20, direction: "both", stop_type: "none", stop_value: 0, target_type: "none", target_value: 0, intraday: false },
      filled: ["direction", "stop_type", "target_type", "stop_value", "target_value", "intraday"],
    });
  });
  it("never fills in the size of a stop that was asked for, or changes a given value", () => {
    const r = fillTemplate("ma_cross", { stop_type: "pct", direction: "long", intraday: true });
    expect(r.params).toMatchObject({ stop_type: "pct", direction: "long", intraday: true });
    expect(r.params).not.toHaveProperty("stop_value");
  });
  it("closes a trade with its session when nothing else would, and says it filled that in", () => {
    const held = (t: string, given = {}, overnight?: boolean) => fillTemplate(t, given, overnight);
    expect(["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"].map((t) => held(t).params.intraday)).toEqual([true, true, false, false]);
    expect(held("ma_cross").filled).toContain("intraday");
    expect(held("gap", {}, true).params.intraday).toBe(false);
    expect(held("gap", { intraday: false })).toMatchObject({ params: { intraday: false }, filled: expect.not.arrayContaining(["intraday"]) });
  });
});

it("charges a fund that is named after an index like a share", () => {
  expect(indiaFee("nse", "NIFTYBEES", true)?.what).toBe("share delivery");
  for (const s of ["BANKNIFTY", "NIFTYFUT", "NIFTY_FUT_2026-01-27"]) expect(indiaFee("nse", s, true)?.what).toBe("index futures");
});

it("asks for no more bars than can be built from the stored ones", () => {
  const s = { market: "nse", symbol: "NIFTY", timeframe: "1m" };
  expect(barLimit(s, 500_000)).toBe(500_000);
  expect(barLimit({ ...s, resample_minutes: 5 }, 500_000)).toBe(500_000);
  expect(barLimit({ ...s, resample_minutes: 15 }, 500_000)).toBe(200_000);
});
