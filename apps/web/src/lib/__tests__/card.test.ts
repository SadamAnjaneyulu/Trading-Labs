import { describe, expect, it } from "vitest";
import { notTested, replacedBy, ruleRows, sourceOf, type Card } from "../card";

const band = "Test on Nifty, Sensex and Banknifty their own 2SD bands, take the opposite of a touch, sl 50 points from the band and tp is mid of the band";
const bandParams = { length: 20, mult: 2, direction: "both", stop_type: "points", stop_value: 50, target_type: "mid", target_value: 0, intraday: true };

it("replaces an older card for the same rule and instrument only", () => {
  const c = (id: string, symbol: string, template?: string) => ({ kind: "card", id, tool: "test_idea", args: { symbol, template }, words: "", rows: [], notTested: [] }) as unknown as Card;
  const old = c("1", "NIFTY", "gap");
  expect(replacedBy(old, [c("2", "NIFTY", "gap")])).toBe(true);
  expect(replacedBy(old, [c("2", "SENSEX", "gap"), c("3", "NIFTY", "ma_cross"), old, { kind: "universe" }])).toBe(false);
});

describe("where a card's parts came from", () => {
  it("says which numbers nobody typed", () => {
    const [entry, exit, side] = ruleRows("band_fade", bandParams, band);
    expect(entry.from).toBe("filled in: 20");
    expect(exit.from).toBe("your words");
    expect(side.from).toBe("filled in");
  });
  it("catches a size the model changed", () => {
    expect(sourceOf("stop 10 points", band)).toBe("chosen by the AI: 10");
  });
});

describe("what a built in rule cannot hold", () => {
  const cases: [string, Parameters<typeof notTested>[1], string[]][] = [
    ["gap fade on sensex, gap 0.4%, stop 100 points target 150 points, only mondays", "gap", ["mondays"]],
    ["fade 2SD bollinger on MNQ 5m, stop 20 points, target mid, only between 9:30 and 11:30", "band_fade", ["between 9:30 and 11:30"]],
    ["15 minute opening range breakout on NIFTY, max 2 trades a day, trail the stop", "opening_range_breakout", ["max 2 trades a day", "trail the stop"]],
    ["opening range breakout, only if price is above the VWAP", "opening_range_breakout", ["only if price is above the vwap", "vwap"]],
    [band, "band_fade", []],
    ["15 minute opening range breakout on NIFTY 5 min, stop other side, target 2R, last 3 years", "opening_range_breakout", []],
    ["gap fade on nifty from 2024 to 2025, stop 50 points", "gap", []],
  ];
  it.each(cases)("%s", (words, template, expected) => {
    for (const e of expected) expect(notTested(words, template)).toContain(e);
    if (!expected.length) expect(notTested(words, template)).toEqual([]);
  });
});
