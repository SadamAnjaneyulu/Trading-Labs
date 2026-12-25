import { describe, expect, it } from "vitest";
import { clockTime, examCsv, holdsPast, microSize, openAfter, perContract, sharedDays, tradingDaysBetween, type ExamTrade } from "@/lib/examLists";

const t = (over: Partial<ExamTrade>): ExamTrade => ({
  session: "2025-03-04", entry: "2025-03-04T15:00:00+00:00", exit: "2025-03-04T18:00:00+00:00", pnl: 100, mae: -50, mfe: 120, ...over,
});

describe("trade lists from a passed exam", () => {
  it("are stored for one contract", () => {
    expect(perContract([t({ pnl: 300, mae: -90, mfe: null })], 3)[0]).toMatchObject({ pnl: 100, mae: -30, mfe: null });
  });

  it("carry the open loss and profit only when every trade has both", () => {
    expect(examCsv([t({}), t({ session: "2025-03-05" })])).toBe("2025-03-04,100,-50,120\n2025-03-05,100,-50,120");
    expect(examCsv([t({}), t({ mae: null })])).toBe("2025-03-04,100\n2025-03-04,100");
  });

  it("are cut to the days every chosen exam covers", () => {
    expect(sharedDays([{ first: "2025-01-02", last: "2025-06-30" }, { first: "2025-03-03", last: "2025-09-30" }])).toEqual({ first: "2025-03-03", last: "2025-06-30" });
    expect(sharedDays([{ first: "2025-01-02", last: "2025-02-28" }, { first: "2025-03-03", last: "2025-09-30" }])).toBeNull();
    expect(tradingDaysBetween("2025-03-03", "2025-03-09")).toBe(5);
  });

  it("count the trades still open after a firm's closing time, in Chicago time", () => {
    // 4 March 2025 is winter time: 21:09 UTC is 15:09 in Chicago.
    const inTime = t({ exit: "2025-03-04T21:09:00+00:00" });
    const late = t({ exit: "2025-03-04T21:10:00+00:00" });
    expect(openAfter([inTime, late], "15:10", 1)).toBe(1);
    expect(openAfter([inTime, late], "15:45", 1)).toBe(0);
    expect(openAfter([inTime], "15:10", 5)).toBe(1); // a 5 minute bar that opened at 15:09 closes at 15:14
  });

  it("treat an evening entry as part of the next trading day", () => {
    const evening = t({ entry: "2025-03-04T00:30:00+00:00", exit: "2025-03-04T16:00:00+00:00" }); // 18:30 on the 3rd to 10:00 on the 4th
    expect(openAfter([evening], "15:10", 1)).toBe(0);
    const overnight = t({ entry: "2025-03-04T15:00:00+00:00", exit: "2025-03-05T16:00:00+00:00" });
    expect(openAfter([overnight], "15:59", 1)).toBe(1);
  });

  it("say how late a futures rule can hold before its exam is used", () => {
    expect(holdsPast({ market: "cme" }, { intraday: true })).toBe("16:00");
    expect(holdsPast({ market: "cme" }, { intraday: false })).toBe("overnight");
    expect(holdsPast({ market: "cme", hours: "08:30-15:10 America/Chicago" }, { intraday: true })).toBeNull();
    expect(holdsPast({ market: "cme", hours: "09:30-16:00 America/New_York" }, { intraday: true })).toBeNull();
    expect(holdsPast({ market: "cme", hours: "08:30-15:45 America/Chicago" }, {})).toBe("15:45");
    expect(holdsPast({ market: "nse" }, { intraday: true })).toBeNull();
  });

  it("write a clock time the way a person reads it", () => {
    expect([clockTime("15:10"), clockTime("00:05"), clockTime("12:00")]).toEqual(["3:10 PM", "12:05 AM", "12:00 PM"]);
  });

  it("know which symbols are micro contracts", () => {
    expect(microSize("MNQ")).toBe(0.1);
    expect(microSize("NQ_RAW")).toBe(1);
  });
});
