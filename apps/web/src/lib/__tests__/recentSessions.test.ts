import { beforeEach, describe, expect, it, vi } from "vitest";

const login = vi.fn(), read = vi.fn();
vi.mock("@/lib/brokers/store", () => ({ breezeLive: () => login() }));
vi.mock("@/lib/live/sessionBars", () => ({ minuteBars: (...a: unknown[]) => read(...a) }));

import { breezeCode, niftyRecent, recentSessions } from "../live/recent";

const bar = (day: string, time = "15:29") => ({ at: Date.parse(`${day}T${time}:00+05:30`), open: 1, high: 1, low: 1, close: 1 });
const EVENING = Date.parse("2026-12-24T20:00:00+05:30");

beforeEach(() => {
  login.mockReset().mockResolvedValue({ appKey: "k", sessionToken: "t" });
  read.mockReset().mockImplementation(async (_i, _l, _from: string, to: string) => [bar(to)]);
});

describe("ICICI's recent finished sessions", () => {
  it("include today only once it has closed, two sessions a call", async () => {
    const rows = await recentSessions("a", "NIFTY", EVENING);
    expect(read).toHaveBeenCalledTimes(6);
    expect(read.mock.calls[0].slice(2, 4)).toEqual(["2026-12-23", "2026-12-24"]);
    expect(rows!.at(-1)!.at).toBe(bar("2026-12-24").at);
    await recentSessions("a", "NIFTY", EVENING + 60_000);
    expect(read).toHaveBeenCalledTimes(6);                          // a finished day is read once
    read.mockClear();
    await recentSessions("b", "NIFTY", Date.parse("2026-12-24T11:00:00+05:30"));
    expect(read.mock.calls[0].slice(2, 4)).toEqual(["2026-12-22", "2026-12-23"]);
  });
  it("are nothing without a login or when any call fails", async () => {
    login.mockResolvedValue(null);
    expect(await recentSessions("c", "NIFTY", EVENING)).toBeUndefined();
    login.mockResolvedValue({ appKey: "k", sessionToken: "t" });
    read.mockRejectedValueOnce(new Error("limit"));
    expect(await recentSessions("c", "NIFTY", EVENING)).toBeUndefined();
    read.mockImplementation(async (i: { symbol: string }, _l, _f, to: string) => (i.symbol === "INDVIX" ? [] : [bar(to)]));
    expect(await niftyRecent("d")).toBeUndefined();                  // the index without India VIX is no use
  });
  it("use ICICI's code for an index", () => {
    expect([breezeCode("BANKNIFTY"), breezeCode("RELIANCE"), breezeCode("NOPE")]).toEqual(["CNXBAN", "RELIND", undefined]);
  });
});
