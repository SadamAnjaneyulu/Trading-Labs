import { describe, expect, it } from "vitest";
import { sawAfter } from "@/lib/checks";
import { datasetFilters, sameMove, seriesFilters, underlying } from "@/lib/research/underlying";
import { bulkCombinations } from "@/lib/research/grid";

describe("series that move on the same prices", () => {
  const same = (market: string, symbol: string) => underlying({ market, symbol });

  it("groups spot with perpetual and an index with its futures and second feed", () => {
    expect(same("binance-perp", "BTCUSDT")).toBe(same("binance", "BTCUSDT"));
    for (const [m, s] of [["nse", "NIFTY_FUT_2026-01-27"], ["nse", "NIFTYFUT"], ["nse_breeze", "NIFTY"], ["nse_breeze", "NIFTY_FUT_2026-01-27"]])
      expect(same(m, s)).toBe(same("nse", "NIFTY"));
    expect(same("nse", "BANKNIFTY")).not.toBe(same("nse", "NIFTY"));
    expect(same("bse", "SENSEX")).not.toBe(same("nse", "SENSEX"));
    expect(same("binance", "ETHUSDT")).not.toBe(same("binance", "BTCUSDT"));
  });

  it("treats a US index's stitched series, traded prices and micro as one, and the US indices as moving together", () => {
    for (const [m, s] of [["cme", "ES_RAW"], ["cme", "MES"], ["cbot", "ES"]]) expect(same(m, s)).toBe(same("cme", "ES"));
    expect(same("cbot", "YM")).toBe(same("cme", "MYM_RAW"));
    expect(same("cme", "NQ")).not.toBe(same("cme", "ES"));
    expect(seriesFilters({ market: "cme", symbol: "MES" })).toContainEqual({ series: { startsWith: "cme/ES_RAW/" } });
    expect(sameMove({ market: "cbot", symbol: "YM" }).map(underlying).sort()).toEqual(["cme/ES", "cme/NQ", "cme/RTY", "cme/YM"]);
    expect(sameMove({ market: "cme", symbol: "CL" })).toHaveLength(1);
    expect(sameMove({ market: "nse", symbol: "NIFTY" })).toHaveLength(3);
  });

  it("filters the database on every one of them, from either side", () => {
    const filters = seriesFilters({ market: "nse", symbol: "NIFTY_FUT_2026-01-27" });
    expect(filters).toContainEqual({ series: { startsWith: "nse/NIFTY/" } });
    expect(filters).toContainEqual({ series: { startsWith: "nse_breeze/NIFTY_FUT_" } });
    expect(datasetFilters({ market: "binance", symbol: "BTCUSDT" })).toContainEqual({
      AND: [{ dataset: { path: ["market"], equals: "binance-perp" } }, { dataset: { path: ["symbol"], equals: "BTCUSDT" } }],
    });
  });

  it("counts bulk tries and earlier looks on a twin", () => {
    const grid = { ideas: [{ market: "binance-perp", symbol: "BTCUSDT", timeframe: "1h", params: { fast: [5, 10] } }] };
    expect(bulkCombinations([{ grid, summary: {} }], { market: "binance", symbol: "BTCUSDT" }).combinations).toBe(2);
    const run = { dataset: { is_end: "2026-01-01", ideas: ["binance-perp/BTCUSDT/1h"] }, summary: { kind: "bulk" }, grid };
    expect(sawAfter([run], "2025-01-01", "binance/BTCUSDT", "2026-06-01")).toBe(1);
    expect(sawAfter([run], "2025-01-01", "binance/ETHUSDT", "2026-06-01")).toBe(0);
  });
});
