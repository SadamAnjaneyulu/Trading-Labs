import { describe, expect, it } from "vitest";
import { coinOf, cryptoSymbol, expectedBars, isCryptoMarket } from "../crypto";

describe("crypto names", () => {
  it("writes every way of naming a pair as Coinbase does", () => {
    for (const s of ["btc", "BTCUSDT", "btc/usd", "BTC-USDC", "BTCUSD", " btc-usd "]) expect(cryptoSymbol(s)).toBe("BTC-USD");
    expect(cryptoSymbol("DOGEUSDT")).toBe("DOGE-USD");
    expect(cryptoSymbol("eth-eur")).toBe("ETH-EUR");
    expect(coinOf("SOLUSDT")).toBe("SOL");
  });

  it("counts the bars a request covers, from Coinbase's first day", () => {
    const now = Date.parse("2026-01-02T00:00:00Z");
    expect(expectedBars({ timeframe: "1m", start: "2026-01-01" }, now)).toBe(1440);
    expect(expectedBars({ timeframe: "1d", start: "2010-01-01", end: "2015-07-30" }, now)).toBe(10);
    expect(expectedBars({ timeframe: "1m" }, now)).toBeNull();
    expect(expectedBars({ timeframe: "3m", start: "2026-01-01" }, now)).toBeNull();
  });

  it("knows only Coinbase as the crypto market", () => {
    expect(isCryptoMarket("coinbase")).toBe(true);
    expect(isCryptoMarket("binance")).toBe(false);
  });
});
