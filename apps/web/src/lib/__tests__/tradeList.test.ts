import { describe, expect, it } from "vitest";
import { clockOn, sameTrades, tradesCsv, tradeZone } from "../tradeList";

const t = { entry_ts: "2022-01-03T14:50:00+00:00", exit_ts: "2022-01-03T20:55:00+00:00", side: "long", entry: 100.5, exit: 110, reason: "session_end", pnl: 184.86 };

describe("trade list", () => {
  it("shows the run's own clock, else the exchange's", () => {
    expect(tradeZone("cme", "09:30-16:00 America/New_York")).toBe("America/New_York");
    expect(tradeZone("nse")).toBe("Asia/Kolkata");
    expect(tradeZone("cme")).toBe("America/New_York");
    expect(tradeZone("crypto")).toBe("UTC");
  });
  it("writes times on that clock, with UTC beside them", () => {
    expect(clockOn(t.entry_ts, "America/New_York")).toBe("2022-01-03 09:50");
    const [head, row] = tradesCsv([t], "America/New_York").split("\n");
    expect(head).toContain("entry price");
    expect(row).toBe(`1,long,2022-01-03 09:50,100.5,2022-01-03 15:55,110,session end,184.86,${t.entry_ts},${t.exit_ts}`);
  });
  it("says whether the rebuilt trades are the stored ones", () => {
    expect(sameTrades([{ exit_ts: "2022-01-03T20:55:00Z", pnl: 184.86 }], [t])).toBe(true);
    expect(sameTrades([{ exit_ts: t.exit_ts, pnl: 184 }], [t])).toBe(false);
    expect(sameTrades([], [t])).toBe(null);
  });
});
