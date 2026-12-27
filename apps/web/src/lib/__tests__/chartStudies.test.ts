import { describe, expect, it } from "vitest";
import { adx, ema, heikinAshi, macd, sma, stochastic, supertrend } from "../live/indicators";

const rising = Array.from({ length: 60 }, (_, i) => ({ open: 100 + i, high: 101.5 + i, low: 99.5 + i, close: 101 + i }));
const falling = rising.map((b) => ({ open: 300 - b.open, high: 300 - b.low, low: 300 - b.high, close: 300 - b.close }));

describe("chart studies", () => {
  it("averages the last n closes and waits for n of them", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([undefined, undefined, 2, 3, 4]);
  });
  it("takes MACD as the fast average less the slow one, with its signal after nine of them", () => {
    const closes = rising.map((b) => b.close), out = macd(closes);
    expect(out[24]).toEqual({});
    expect(out[25].macd).toBeCloseTo(ema(closes, 12)[25] - ema(closes, 26)[25]);
    expect(out[32].signal).toBeUndefined();
    expect(out[33].hist).toBeCloseTo(out[33].macd! - out[33].signal!);
    expect(out[59].macd).toBeGreaterThan(0);
  });
  it("keeps the supertrend under a rising market and over a falling one, and flips on a close through it", () => {
    const up = supertrend(rising), down = supertrend(falling);
    expect(up[8]).toBeUndefined();
    expect(up.slice(9).every((p, i) => p!.up && p!.value < rising[i + 9].close)).toBe(true);
    expect(down.slice(20).every((p, i) => !p!.up && p!.value > falling[i + 20].close)).toBe(true);
    const turned = supertrend([...rising, { open: 160, high: 160, low: 90, close: 91 }]);
    expect(turned.at(-1)!.up).toBe(false);
  });
  it("places the close in the recent range", () => {
    const out = stochastic(rising);
    expect(out[14].k).toBeUndefined();
    expect(out[59].k).toBeCloseTo((100 * (rising[59].close - rising[46].low)) / (rising[59].high - rising[46].low));
    expect(out[59].d).toBeCloseTo(out[59].k!);
    expect(stochastic(Array.from({ length: 20 }, () => ({ high: 5, low: 5, close: 5 })))[19].k).toBe(50);
  });
  it("reads a one way market as a strong trend in that direction", () => {
    const up = adx(rising).at(-1)!, down = adx(falling).at(-1)!;
    expect(adx(rising)[26].adx).toBeUndefined();
    expect(adx(rising)[27].adx).toBeDefined();
    expect(up.adx).toBeCloseTo(100);
    expect([up.minus, down.plus]).toEqual([0, 0]);
    expect(up.plus).toBeGreaterThan(0);
  });
  it("averages Heikin Ashi candles from the ones before and leaves the given bars alone", () => {
    const bars = [{ open: 10, high: 14, low: 8, close: 12 }, { open: 12, high: 13, low: 11, close: 12 }];
    expect(heikinAshi(bars)).toEqual([{ open: 11, high: 14, low: 8, close: 11 }, { open: 11, high: 13, low: 11, close: 12 }]);
    expect(bars[0].open).toBe(10);
  });
});
