import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const strikes = Array.from({ length: 81 }, (_, i) => 23000 + 50 * i);
const chain = ["2026-12-22", "2026-12-29", "2027-01-05"].flatMap((expiry) =>
  strikes.flatMap((strike) => (["C", "P"] as const).map((right) => ({ token: "1", expiry, strike, right }))));
vi.mock("../live/breeze", async (original) => ({
  ...(await original<typeof import("../live/breeze")>()),
  contracts: vi.fn(async () => chain),
  listedFutures: vi.fn(async () => ["2026-12-29", "2027-01-26"]),
}));

import { CALL_BUDGET, dayBars, dayInput, pickExpiries, wantedContracts, wingStrikes, withinBudget } from "../live/day";

const login = { appKey: "k", sessionToken: "s" };
const candle = (time: string, close: unknown, open_interest: unknown = "1000") => ({ datetime: `2026-12-21 ${time}`, close, open_interest });
afterEach(() => vi.unstubAllGlobals());

/** ICICI's replies: the index moves from `from` to `to`; every option trades at 100. Weekend days have nothing. */
function breeze(from: number, to: number) {
  const asked: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    asked.push(q);
    const day = q.get("from_date")!.slice(0, 10);
    const at = (time: string, close: number) => ({ datetime: `${day} ${time}`, close: String(close), open_interest: "500" });
    const rows = day === "2026-12-19" || day === "2026-12-20" ? []
      : q.get("product_type") === "options" ? [at("09:15:00", 100), at("09:19:00", 100)]
      : [at("09:15:00", from), at("09:19:00", from), at("09:45:00", to)];
    return new Response(JSON.stringify({ Status: 200, Success: rows }));
  }));
  return asked;
}

describe("day table bars", () => {
  it("keeps trading minutes of that day with a real price", () => {
    const rows = [candle("09:08:00", 10), candle("09:15:00", "11"), candle("09:16:00", 0), candle("09:17:00", 12, ""),
      candle("15:45:00", 13), { datetime: "2026-12-18 10:00:00", close: 14 }, candle("09:15:00", 15)];
    expect(dayBars(rows, "2026-12-21")).toEqual([[555, 15, 1000], [557, 12, null]]);
  });

  it("reads the next expiry too only when the nearest is under 7 days away, and never today's", () => {
    expect(pickExpiries(chain, "2026-12-21")).toEqual(["2026-12-22", "2026-12-29"]);
    expect(pickExpiries(chain, "2026-12-22")).toEqual(["2026-12-29"]);        // 7 days out, on the expiry day
    expect(pickExpiries(chain, "2026-12-23")).toEqual(["2026-12-29", "2027-01-05"]);
    expect(pickExpiries(chain, "2027-01-05")).toEqual([]);
  });

  it("sizes the wings from the price of the straddle and the time left", () => {
    const week = wingStrikes(25000, 400, 8 / 365, 50);
    expect(week).toBeGreaterThanOrEqual(8);          // 25 delta is about 7 strikes out here
    expect(week).toBeLessThanOrEqual(11);
    expect(wingStrikes(25000, 80, 1 / 365, 50)).toBeLessThan(week);
    expect(wingStrikes(25000, null, 30 / 365, 50)).toBe(20);
  });

  it("asks for puts below and calls above, and drops the farthest first when short of calls", () => {
    const wanted = wantedContracts(chain, "2026-12-29", 24990, 25110, 4, 50);
    const of = (right: string) => wanted.filter((w) => w.right === right).map((w) => w.strike);
    expect([Math.min(...of("P")), Math.max(...of("P"))]).toEqual([24800, 25200]);
    expect([Math.min(...of("C")), Math.max(...of("C"))]).toEqual([24900, 25300]);
    const some = withinBudget(wanted, 24990, 25110, 25100, 6);
    expect(some.asked.every((w) => w.strike >= 25000 && w.strike <= 25100)).toBe(true);
    expect(some.left).toBe(wanted.length - 6);
    expect(withinBudget(wanted, 24990, 25110, 25100, 500).left).toBe(0);
  });

  it("reads the index, the future and both expiries for today", async () => {
    const asked = breeze(25000, 25100);
    const { input, meta } = await dayInput("NIFTY", login, Date.parse("2026-12-21T10:00:00+05:30"));
    expect(input.day).toBe("2026-12-21");
    expect(input.spot).toEqual([[555, 25000], [559, 25000], [585, 25100]]);
    expect(input.expiries.map((e) => e.expiry)).toEqual(["2026-12-22", "2026-12-29"]);
    expect(meta.future).toBe("2026-12-29");
    expect(meta.contracts).toBe(asked.length);
    expect(meta.contracts).toBeLessThanOrEqual(CALL_BUDGET);
    expect(meta.left_out).toBe(0);
    const options = asked.filter((q) => q.get("product_type") === "options");
    expect(new Set(options.map((q) => `${q.get("expiry_date")}/${q.get("right")}/${q.get("strike_price")}`)).size).toBe(options.length);
    expect(options[0].get("exch_code")).toBe("NFO");
    expect(input.expiries[0].contracts[0].bars[0]).toEqual([555, 100, 500]);
  });

  it("takes the last session before 9:20 and over a weekend", async () => {
    breeze(25000, 25000);
    expect((await dayInput("NIFTY", login, Date.parse("2026-12-21T09:17:00+05:30"))).input.day).toBe("2026-12-18");
    expect((await dayInput("NIFTY", login, Date.parse("2026-12-20T12:00:00+05:30"))).input.day).toBe("2026-12-18");
  });

  it("stays inside the call limit on a very wide day", async () => {
    const asked = breeze(24000, 26500);
    const { meta } = await dayInput("NIFTY", login, Date.parse("2026-12-21T10:00:00+05:30"));
    expect(asked.length).toBe(CALL_BUDGET);
    expect(meta.left_out).toBeGreaterThan(0);
  });
});
