import { describe, expect, it } from "vitest";
import { dragPoint, finish, isDrawing, rewardToRisk, type Drawing } from "../live/drawings";
import { ema, volumeProfile, vwap, withVolume } from "../live/indicators";

const bar = (at: number, low: number, high: number, close: number, volume?: number) => ({ at, open: low, high, low, close, volume });

describe("VWAP", () => {
  it("weights the typical price by volume and starts again each session", () => {
    const out = vwap([bar(1, 9, 11, 10, 100), bar(2, 19, 21, 20, 300), bar(101, 29, 31, 30, 5)], (at) => (at < 100 ? "a" : "b"));
    expect(out.map((p) => p.vwap)).toEqual([10, 17.5, 30]);
    expect(out[1].sd).toBeCloseTo(Math.sqrt(0.25 * 100 + 0.75 * 400 - 17.5 ** 2), 10);
    expect(out[2]).toMatchObject({ day: "b", sd: 0 });
  });
  it("gives no point for a session with no volume", () => {
    expect(vwap([bar(1, 9, 11, 10)], () => "a")).toEqual([]);
  });
});

describe("volume profile", () => {
  it("keeps all the volume, finds the busiest price and holds 70% in the value area", () => {
    const found = volumeProfile([bar(1, 100, 102, 101, 10), bar(2, 104, 106, 105, 60), bar(3, 108, 110, 109, 30)], 10)!;
    expect(found.total).toBeCloseTo(100, 8);
    expect(found.poc).toBeGreaterThanOrEqual(104);
    expect(found.poc).toBeLessThanOrEqual(106);
    const held = found.volumes.reduce((sum, v, i) => {
      const middle = found.low + (i + 0.5) * found.step;
      return middle > found.val && middle < found.vah ? sum + v : sum;
    }, 0);
    expect(held).toBeGreaterThanOrEqual(70);
    expect(found.val).toBeLessThanOrEqual(found.poc);
    expect(found.vah).toBeGreaterThanOrEqual(found.poc);
  });
  it("handles a bar with no range and bars with no volume", () => {
    expect(volumeProfile([bar(1, 100, 100, 100, 7)])!.total).toBe(7);
    expect(volumeProfile([bar(1, 100, 101, 100)])).toBeNull();
  });
});

describe("other chart sums", () => {
  it("starts the moving average on the first close", () => {
    expect(ema([10, 13], 2)).toEqual([10, 12]);
  });
  it("lends the future's volume to the index minute for minute and keeps the index prices", () => {
    const index = [bar(1, 9, 11, 10), bar(2, 9, 11, 10)];
    const out = withVolume(index, [bar(2, 90, 110, 100, 50), bar(3, 90, 110, 100, 70)]);
    expect(out).toEqual([index[0], { ...index[1], volume: 50 }]);
    expect(withVolume(index, [])).toBe(index);
  });
});

describe("position drawings", () => {
  const made = (tool: "long" | "short", stop: number): Drawing => ({ id: "a", tool, points: finish(tool, [{ at: 1, price: 100 }, { at: 5, price: stop }]) });
  it("puts the stop against the trade wherever the second click was, and the target at twice the risk", () => {
    expect(made("long", 104).points.map((p) => p.price)).toEqual([100, 96, 108]);
    expect(made("short", 96).points.map((p) => p.price)).toEqual([100, 104, 92]);
    expect(rewardToRisk(made("long", 96))).toBe(2);
    expect(rewardToRisk(made("long", 100))).toBeNull();
    expect(isDrawing(made("long", 96))).toBe(true);
  });
  it("moves the stop and target together in time when one is dragged", () => {
    const out = dragPoint(made("long", 96), 2, { at: 9, price: 112 });
    expect(out.points).toEqual([{ at: 1, price: 100 }, { at: 9, price: 96 }, { at: 9, price: 112 }]);
  });
});
