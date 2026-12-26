import { describe, expect, it } from "vitest";
import { coinOf, cryptoSymbol, isCryptoMarket } from "../crypto";

describe("crypto names", () => {
  it("writes every way of naming a pair as Coinbase does", () => {
    for (const s of ["btc", "BTCUSDT", "btc/usd", "BTC-USDC", "BTCUSD", " btc-usd "]) expect(cryptoSymbol(s)).toBe("BTC-USD");
    expect(cryptoSymbol("DOGEUSDT")).toBe("DOGE-USD");
    expect(cryptoSymbol("eth-eur")).toBe("ETH-EUR");
    expect(coinOf("SOLUSDT")).toBe("SOL");
  });

  it("knows only Coinbase as the crypto market", () => {
    expect(isCryptoMarket("coinbase")).toBe(true);
    expect(isCryptoMarket("binance")).toBe(false);
  });
});
