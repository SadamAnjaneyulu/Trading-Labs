import { describe, expect, it } from "vitest";
import { shownBy } from "@/lib/research/seenDays";
import { shownRows, studyCsv, studyLabel, studyRequest, tries, type StudyRequest, type StudyRow } from "@/lib/research/windowStudy";

const ask: StudyRequest = { symbol: "ES", instrument: "future", side: "buy", step: 5, first: "09:30", last: "16:00", start: "2021-12-28", end: "2024-12-27" };
const row = (window: string, change: Partial<StudyRow> = {}): StudyRow => ({
  day: "All days", window, trades: 10, trades_per_day: 1, win: 50, pf: 1, sharpe: 0, return: 0, max_dd: 1,
  gross_win: 50, gross_pf: 1, gross_sharpe: 0, gross_return: 0, gross_max_dd: 1, ...change,
});

describe("time windows study", () => {
  it("takes each market only the way it trades", () => {
    expect(studyRequest.safeParse(ask).success).toBe(true);
    expect(studyRequest.safeParse({ ...ask, instrument: "call" }).success).toBe(false);
    expect(studyRequest.safeParse({ ...ask, symbol: "NIFTY" }).success).toBe(false);
    expect(studyRequest.safeParse({ ...ask, symbol: "NIFTY", instrument: "call_put" }).success).toBe(true);
    expect(studyRequest.safeParse({ ...ask, step: 0 }).success).toBe(false);
    expect(studyLabel(ask)).toBe("Time windows: buy ES, 5 min, 2021-12-28 to 2024-12-27");
  });

  it("sorts one day, best first, with missing figures last", () => {
    const rows = [row("09:35-09:40", { sharpe: 1, max_dd: 3, gross_sharpe: 0.1 }), row("09:30-09:35", { sharpe: null, max_dd: 2, gross_sharpe: 2 }), row("09:40-09:45", { sharpe: 3, max_dd: 1, gross_sharpe: 1 }), row("09:30-09:35", { day: "Monday" })];
    const windows = (sort: Parameters<typeof shownRows>[2], before = false) => shownRows(rows, "All days", sort, before).map((r) => r.window.slice(0, 5));
    expect(windows("window")).toEqual(["09:30", "09:35", "09:40"]);
    expect(windows("sharpe")).toEqual(["09:40", "09:35", "09:30"]);
    expect(windows("sharpe", true)).toEqual(["09:30", "09:40", "09:35"]);
    expect(windows("max_dd")).toEqual(["09:40", "09:30", "09:35"]);
  });

  it("counts every row with a trade as a try and writes all of them to the CSV", () => {
    const rows = [row("09:30-09:35"), row("09:35-09:40", { trades: 0, win: null, pf: null })];
    expect(tries(rows)).toBe(1);
    const lines = studyCsv(rows).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0].split(",")).toHaveLength(14);
    expect(lines[2]).toBe("All days,09:35-09:40,0,1,,,0,0,1,50,1,0,0,1");
  });

  it("marks the days it read as seen", () => {
    const run = { dataset: { market: "cme", symbol: "ES", from: "2021-12-28", to: "2024-12-27", request: ask }, summary: { kind: "window_study" } };
    expect(shownBy(run)).toEqual([expect.objectContaining({ rule: null, first: "2021-12-28", last: "2024-12-27" })]);
  });
});
