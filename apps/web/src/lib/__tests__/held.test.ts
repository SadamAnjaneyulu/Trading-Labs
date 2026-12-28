import { describe, expect, it } from "vitest";
import { heldSeries } from "@/lib/research/held";

const lock = (series: string, day: string) => ({ series, oosStart: new Date(`${day}T00:00:00Z`) });
const at = (held: ReturnType<typeof heldSeries>, market: string, symbol: string) =>
  held.find((h) => h.market === market && h.symbol === symbol)?.start;

describe("held back days for the chat agent", () => {
  it("holds indices that move together, their futures and every expiry, from the earliest lock", () => {
    const held = heldSeries([lock("nse/BANKNIFTY/1m", "2026-01-29"), lock("nse/NIFTY/1m", "2024-11-18")]);
    for (const [market, symbol] of [["nse", "NIFTY"], ["nse", "BANKNIFTY"], ["bse", "SENSEX"], ["nse", "NIFTYFUT"], ["nse_breeze", "NIFTY"]])
      expect(at(held, market, symbol)).toBe("2024-11-18");
    expect(held.find((h) => h.symbol === "NIFTY_FUT_")?.dated).toBe(true);
  });

  it("turns the all shares lock into one entry that leaves the indices out, and covers US index names", () => {
    const held = heldSeries([lock("nse/*/1m", "2024-11-18"), lock("cme/NQ/1m", "2025-06-26")]);
    expect(held.find((h) => h.symbol === "*")?.but_not).toContain("NIFTY");
    for (const symbol of ["NQ", "ES", "MNQ", "NQ_RAW"]) expect(at(held, "cme", symbol)).toBe("2025-06-26");
    expect(heldSeries([])).toEqual([]);
  });
});
