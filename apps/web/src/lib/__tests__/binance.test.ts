import { describe, expect, it } from "vitest";
import { inAgentScope } from "../agentScope";
import { expectedBars } from "../binance";

describe("binance helpers", () => {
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
