import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { growwDepth, growwIV, listing, login, readListing, segmentOf } from "../growwVendor";

vi.mock("server-only", () => ({}));

const at = "2026-01-06T04:00:00.000Z";
const dates = ["2026-01-08", "2026-01-15"];
const call = vi.fn<typeof fetch>();
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const ok = (payload: unknown) => reply({ status: "SUCCESS", payload });
const fail = (code: string, status: number, message = "") => reply({ status: "FAILURE", error: { code, message } }, status);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at));
  call.mockReset();
  vi.stubGlobal("fetch", call);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("login", () => {
  const credentials = { apiKey: "fixture-key", secret: "fixture-secret" };

  it("signs the time with the secret and never sends the secret", async () => {
    call.mockResolvedValueOnce(reply({ token: "session" }));
    await expect(login(credentials)).resolves.toEqual({ token: "session", endsAt: new Date("2026-01-07T00:30:00Z") });
    const [url, init] = call.mock.calls[0];
    const timestamp = String(Date.parse(at) / 1000);
    expect(url).toBe("https://api.groww.in/v1/token/api/access");
    expect(JSON.parse(String(init?.body))).toEqual({ key_type: "approval", timestamp,
      checksum: createHash("sha256").update("fixture-secret" + timestamp).digest("hex") });
    expect(JSON.stringify(init)).not.toContain("fixture-secret");
  });

  it("ends before 06:00 IST on the same day when the login is made at night", async () => {
    vi.setSystemTime(new Date("2026-01-06T00:10:00Z"));
    call.mockResolvedValueOnce(ok({ token: "session" }));
    await expect(login(credentials)).resolves.toMatchObject({ endsAt: new Date("2026-01-06T00:30:00Z") });
  });

  it("asks for the daily approval when refused, without repeating Groww's reply", async () => {
    for (const answer of [fail("GA005", 401, "fixture-key"), fail("GA001", 400), ok({})]) {
      call.mockResolvedValueOnce(answer);
      await expect(login(credentials)).rejects.toMatchObject({ login: true, message: expect.stringMatching(/^(?!.*fixture).*Approve/) });
    }
    call.mockRejectedValueOnce(new Error("fixture-key"));
    await expect(login(credentials)).rejects.toMatchObject({ login: false, message: expect.not.stringContaining("fixture") });
    call.mockResolvedValueOnce(fail("GA003", 429));
    await expect(login(credentials)).rejects.toMatchObject({ login: false, message: expect.stringContaining("limit") });
  });
});

const csv = [
  "exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,underlying_symbol,expiry_date",
  "NSE,2885,RELIANCE,NSE-RELIANCE,\"Reliance, Industries\",EQ,CASH,,",
  "NSE,NIFTY,NIFTY,NSE-NIFTY,Nifty 50,IDX,CASH,,",
  "NSE,1,NIFTY26JANFUT,NSE-NIFTY-29Jan26-FUT,,FUT,FNO,NIFTY,2026-01-29",
  ...["2026-02-24", "2026-01-22", "2026-01-06", "2026-01-13", "2026-01-29", "2026-01-13", "2026-06-30"].map((d, i) =>
    `NSE,${i + 10},NIFTY26${i}CE,x,,CE,FNO,NIFTY,${d}`),
  "NSE,99,NIFTYNXT50X,x,,CE,FNO,NIFTYNXT50,2026-01-07",
].join("\r\n");

describe("instrument list", () => {
  const now = new Date(at);
  it("finds the depth instrument and the next four option expiries after today", () => {
    expect(readListing(csv, "NSE:RELIANCE", "NSE:NIFTY", now)).toEqual({
      segment: "CASH", expiries: ["2026-01-13", "2026-01-22", "2026-01-29", "2026-02-24"] });
    expect(readListing(csv, "NSE:NIFTY26JANFUT", null, now)).toEqual({ segment: "FNO", expiries: [] });
    expect(() => readListing(csv, "NSE:NIFTY", null, now)).toThrow(/no order book/);
    expect(() => readListing("a,b\n", null, null, now)).toThrow(/columns/);
  });

  it("refuses unknown symbols and underlyings without options", async () => {
    call.mockImplementation(async () => new Response(csv));
    await expect(listing("NSE:NIFTY25DECFUT", null)).rejects.toThrow(/does not list/);
    await expect(listing(null, "NSE:RELIANCE")).rejects.toThrow(/two or more/);
    await expect(listing("NSE:RELIANCE", "NSE:NIFTY")).resolves.toMatchObject({ segment: "CASH" });
  });

  it("tells contracts from shares", () => {
    expect(["NIFTY26DECFUT", "NIFTY25N1823450CE", "RELIANCE26JAN1500PE"].map(segmentOf)).toEqual(["FNO", "FNO", "FNO"]);
    expect(["RELIANCE", "RELIANCE-BE", "3MINDIA", "BAJFINANCE"].map(segmentOf)).toEqual(["CASH", "CASH", "CASH", "CASH"]);
  });
});

const book = {
  buy: [{ price: 99, quantity: 7 }, { price: 0, quantity: 0 }, { price: 100, quantity: 4 }],
  sell: [{ price: 102, quantity: 8 }, { price: 101, quantity: 5 }],
};

describe("order book", () => {
  it("pairs real levels, best first, at the time we saw them", async () => {
    call.mockResolvedValueOnce(ok({ depth: book, last_trade_time: 1 }));
    await expect(growwDepth("session", "NSE:RELIANCE")).resolves.toEqual({ at, clock: "observed", rows: [[100, 4, 101, 5], [99, 7, 102, 8]] });
    expect(call).toHaveBeenCalledExactlyOnceWith("https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=RELIANCE",
      expect.objectContaining({ headers: { Authorization: "Bearer session", Accept: "application/json", "X-API-VERSION": "1.0" }, redirect: "error" }));
  });

  it("rejects empty, crossed and refused books", async () => {
    for (const depth of [{ buy: [], sell: [] }, { ...book, sell: [{ price: 98, quantity: 1 }] }]) {
      call.mockResolvedValueOnce(ok({ depth }));
      await expect(growwDepth("session", "NSE:RELIANCE")).rejects.toThrow(/two-sided/);
    }
    call.mockResolvedValueOnce(fail("GA005", 403));
    await expect(growwDepth("session", "NSE:RELIANCE")).rejects.toMatchObject({ login: true });
    call.mockResolvedValueOnce(fail("GA004", 404));
    await expect(growwDepth("session", "NSE:RELIANCE")).rejects.toThrow(/does not know/);
    await expect(growwDepth("session", "NSE:A/../B")).rejects.toThrow(/trading symbol/);
  });
});

const strike = (ce: number, pe: number) => ({ CE: { greeks: { iv: ce } }, PE: { greeks: { iv: pe } } });

describe("option chains", () => {
  it("reads calls and puts from one request per expiry and skips untraded strikes", async () => {
    call.mockImplementation(async () => ok({ underlying_ltp: 101, strikes: { 100: strike(15, 19), 102: strike(20, 24), 104: strike(0, 0) } }));
    await expect(growwIV("session", "NSE:NIFTY", ["2026-01-06", ...dates])).resolves.toEqual({
      ce: { at, clock: "observed", rows: [[2, 100, 15], [2, 102, 20], [9, 100, 15], [9, 102, 20]] },
      pe: { at, clock: "observed", rows: [[2, 100, 19], [2, 102, 24], [9, 100, 19], [9, 102, 24]] },
    });
    expect(call.mock.calls.map(([url]) => url)).toEqual(dates.map((d) =>
      `https://api.groww.in/v1/option-chain/exchange/NSE/underlying/NIFTY?expiry_date=${d}`));
  });

  it("keeps the sixty strikes nearest the price and needs two expiries", async () => {
    const strikes = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [70 + i, strike(15, 20)]));
    call.mockImplementation(async () => ok({ underlying_ltp: 100, strikes }));
    const { ce } = await growwIV("session", "NSE:NIFTY", dates);
    expect(ce.rows).toHaveLength(120);
    expect(Math.max(...ce.rows.map(([, k]) => k))).toBe(129);
    await expect(growwIV("session", "NSE:NIFTY", [dates[0]])).rejects.toThrow(/two to four/);
  });
});
