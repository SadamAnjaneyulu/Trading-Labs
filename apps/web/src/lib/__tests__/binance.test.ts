import { describe, expect, it } from "vitest";
import { inAgentScope } from "../agentScope";
import { expectedBars, historyUrl, mergeCandles, parseHistory, parseStream, streamUrl } from "../binance";

const row = (t: number, c: string) => [t, "1", "3", "0.5", c, "10", t + 59_999, "0", 1, "0", "0", "0"];
const msg = (over = {}, k = {}) => JSON.stringify({ e: "kline", s: "BTCUSDT", k: { t: 60_000, i: "1m", o: "1", h: "2", l: "0.5", c: "1.5", v: "7", ...k }, ...over });

describe("binance helpers", () => {
  it("builds the documented addresses", () => {
    expect(historyUrl("binance", "BTCUSDT", "5m")).toBe("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=1000");
    expect(historyUrl("binance-perp", "BTCUSDT", "5m", 600)).toBe("https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=1500&endTime=599999");
    expect(streamUrl("binance", "BTCUSDT", "1m")).toBe("wss://data-stream.binance.vision/ws/btcusdt@kline_1m");
    expect(streamUrl("binance-perp", "BTCUSDT", "1m")).toBe("wss://fstream.binance.com/market/ws/btcusdt@kline_1m");
  });
  it("reads history and ignores stream messages for another series", () => {
    expect(parseHistory([row(60_000, "2")])).toEqual([{ time: 60, open: 1, high: 3, low: 0.5, close: 2, volume: 10 }]);
    expect(() => parseHistory({ code: -1 })).toThrow();
    expect(parseStream(msg(), "BTCUSDT", "1m")?.close).toBe(1.5);
    for (const bad of [msg({ s: "ETHUSDT" }), msg({}, { i: "5m" }), msg({ e: "trade" }), "not json", msg({}, { c: "x" })])
      expect(parseStream(bad, "BTCUSDT", "1m")).toBeNull();
  });
  it("merges by time with the newest value winning", () => {
    const m = mergeCandles(parseHistory([row(60_000, "2"), row(120_000, "2")]), parseHistory([row(120_000, "3"), row(0, "1")]));
    expect(m.map((c) => [c.time, c.close])).toEqual([[0, 1], [60, 2], [120, 3]]);
  });
  it("counts the bars a request covers", () => {
    const now = Date.parse("2026-01-02T00:00:00Z");
    expect(expectedBars({ market: "binance", timeframe: "1m", start: "2026-01-01" }, now)).toBe(1440);
    expect(expectedBars({ market: "binance", timeframe: "1d", start: "2010-01-01", end: "2017-07-11" }, now)).toBe(10);
    expect(expectedBars({ market: "binance", timeframe: "1m" }, now)).toBeNull();
    expect(expectedBars({ market: "binance", timeframe: "7m", start: "2026-01-01" }, now)).toBeNull();
  });
  it("lets the agent answer about pairs", () => {
    expect(inAgentScope([{ role: "user", content: "try the same on SOLUSDT" }] as never)).toBe(true);
  });
});
