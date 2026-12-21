import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dhanDepth, DhanError, dhanIV, expiries, verifyDhan } from "../dhanVendor";

vi.mock("server-only", () => ({}));

const at = "2026-01-06T18:45:00.000Z";
const dates = ["2026-01-08", "2026-01-15"];
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const dataResponse = (data: unknown) => response({ status: "success", data });
const call = vi.fn<typeof fetch>();
let nextClient = 100_000;
const credentials = (token = "fixture-token") => ({ clientId: String(nextClient++), token });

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

describe("authenticated Dhan profile", () => {
  it("matches the returned client ID and bounds expiry with token metadata", async () => {
    const token = `eyJhbGciOiJIUzUxMiJ9.${Buffer.from(JSON.stringify({ exp: Date.parse("2026-01-07T11:00:00Z") / 1000 })).toString("base64url")}.fixture`;
    const account = credentials(token);
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId,
      tokenValidity: "2026-01-07 16:00:00", dataPlan: "Active", dataValidity: "2026-01-08" }));
    await expect(verifyDhan(account)).resolves.toEqual({ expiresAt: new Date("2026-01-07T10:30:00Z") });
    expect(call).toHaveBeenCalledExactlyOnceWith("https://api.dhan.co/v2/profile", expect.objectContaining({
      method: "GET", headers: { "access-token": token, dhanClientId: account.clientId },
      cache: "no-store", redirect: "error", signal: expect.any(AbortSignal),
    }));
  });

  it("interprets a minute-resolution profile expiry in India time", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId, tokenValidity: "07/01/2026 09:20" }));
    await expect(verifyDhan(account)).resolves.toEqual({ expiresAt: new Date("2026-01-07T03:50:00Z") });
  });

  it("caps missing or longer metadata to 24 hours", async () => {
    const account = credentials();
    const expected = { expiresAt: new Date("2026-01-07T18:45:00Z") };
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId, tokenValidity: "2026-01-10T05:00:00Z" }));
    await expect(verifyDhan(account)).resolves.toEqual(expected);
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId }));
    await expect(verifyDhan(account)).resolves.toEqual(expected);
  });

  it("rejects the wrong identity, expired metadata and missing data entitlement", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(response({ dhanClientId: "mismatch" }));
    await expect(verifyDhan(account)).rejects.toMatchObject({ name: "DhanError", expired: true });
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId, tokenValidity: "2026-01-06T18:00:00Z" }));
    await expect(verifyDhan(account)).rejects.toMatchObject({ name: "DhanError", expired: true });
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId, dataPlan: "Inactive" }));
    await expect(verifyDhan(account)).rejects.toMatchObject({ name: "DhanError", expired: false });
    call.mockResolvedValueOnce(response({ dhanClientId: account.clientId, dataPlan: "Active", dataValidity: "2026-01-06" }));
    await expect(verifyDhan(account)).rejects.toMatchObject({ name: "DhanError", expired: false });
  });

  it("classifies authentication and subscription errors without exposing provider replies", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(response({ status: "failure", remarks: { "807": account.token } }));
    await expect(verifyDhan(account)).rejects.toMatchObject({ expired: true, message: expect.not.stringContaining(account.token) });
    call.mockResolvedValueOnce(response({ errorCode: "806", errorMessage: account.token }, 403));
    await expect(verifyDhan(account)).rejects.toMatchObject({ expired: false, message: expect.not.stringContaining(account.token) });
    call.mockRejectedValueOnce(new Error(account.token));
    await expect(verifyDhan(account)).rejects.toMatchObject({ expired: false, message: expect.not.stringContaining(account.token) });
  });
});

const depth = {
  buy: [{ price: 99, quantity: 7 }, { price: 0, quantity: 0 }, { price: 100, quantity: 4 }],
  sell: [{ price: 102, quantity: 8 }, { price: 101, quantity: 5 }],
};
const quote = (extra = {}) => dataResponse({ NSE_EQ: { 123: { depth, last_trade_time: "stale", ...extra } } });

describe("read-only depth", () => {
  it("extracts actual levels and labels observed time independently of the last trade", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(quote());
    await expect(dhanDepth(account, "NSE_EQ:123")).resolves.toEqual({ at, clock: "observed", rows: [[100, 4, 101, 5], [99, 7, 102, 8]] });
    expect(call).toHaveBeenCalledExactlyOnceWith("https://api.dhan.co/v2/marketfeed/quote", expect.objectContaining({
      method: "POST", body: '{"NSE_EQ":[123]}', cache: "no-store", redirect: "error",
      headers: { "client-id": account.clientId, "access-token": account.token, "Content-Type": "application/json" },
    }));
  });

  it("uses provider quote time and rejects stale, future and crossed books", async () => {
    call.mockResolvedValueOnce(quote({ timestamp: "07/01/2026 00:14:58" }));
    await expect(dhanDepth(credentials(), "NSE_EQ:123")).resolves.toMatchObject({
      at: "2026-01-06T18:44:58.000Z", clock: "exchange",
    });
    call.mockResolvedValueOnce(quote({ timestamp: "2026-01-06T18:44:29Z" }));
    await expect(dhanDepth(credentials(), "NSE_EQ:123")).rejects.toThrow(/timestamp/);
    call.mockResolvedValueOnce(quote({ timestamp: "2026-01-06T18:45:03Z" }));
    await expect(dhanDepth(credentials(), "NSE_EQ:123")).rejects.toThrow(/timestamp/);
    call.mockResolvedValueOnce(quote({ depth: { ...depth, sell: [{ price: 98, quantity: 1 }] } }));
    await expect(dhanDepth(credentials(), "NSE_EQ:123")).rejects.toThrow(/two-sided/);
  });

  it("limits an account to one quote request per second", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(quote());
    await dhanDepth(account, "NSE_EQ:123");
    await expect(dhanDepth(account, "NSE_EQ:999")).rejects.toThrow(/rate limited/);
    vi.setSystemTime(Date.parse(at) + 1000);
    call.mockResolvedValueOnce(quote());
    await dhanDepth(account, "NSE_EQ:123");
    expect(call).toHaveBeenCalledTimes(2);
  });
});

const strike = (ce: number, pe: number) => ({ ce: { implied_volatility: ce }, pe: { implied_volatility: pe } });
const options = (timestamp?: string) => dataResponse({ timestamp, last_price: 101,
  oc: { "100.000000": strike(15, 19), "102.000000": strike(20, 24), "104.000000": strike(0, 0) } });

describe("read-only option chains", () => {
  it("selects the nearest four distinct future India-calendar expiries", async () => {
    call.mockResolvedValueOnce(dataResponse(["2026-02-19", "2026-01-29", "2026-01-15", "2026-01-07", "2026-01-22", "2026-01-08", "2026-01-08", "2026-02-30"]));
    await expect(expiries(credentials(), "IDX_I:13")).resolves.toEqual(["2026-01-08", "2026-01-15", "2026-01-22", "2026-01-29"]);
    expect(call).toHaveBeenCalledExactlyOnceWith("https://api.dhan.co/v2/optionchain/expirylist", expect.objectContaining({
      body: '{"UnderlyingScrip":13,"UnderlyingSeg":"IDX_I"}',
    }));
  });

  it("reuses each expiration packet for call and put IV and preserves vendor percentages", async () => {
    call.mockResolvedValueOnce(options("2026-01-06T18:44:58Z")).mockResolvedValueOnce(options());
    const time = { at: "2026-01-06T18:44:58.000Z", clock: "exchange" };
    await expect(dhanIV(credentials(), "IDX_I:13", [dates[1], "2026-01-07", dates[0]])).resolves.toEqual({
      ce: { ...time, rows: [[1, 100, 15], [1, 102, 20], [8, 100, 15], [8, 102, 20]] },
      pe: { ...time, rows: [[1, 100, 19], [1, 102, 24], [8, 100, 19], [8, 102, 24]] },
    });
    expect(call.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual(dates.map(Expiry =>
      ["https://api.dhan.co/v2/optionchain", { UnderlyingScrip: 13, UnderlyingSeg: "IDX_I", Expiry }]));
  });

  it("blocks repeated expiries for three seconds and propagates terminal auth failures", async () => {
    const account = credentials();
    call.mockResolvedValueOnce(options()).mockResolvedValueOnce(options());
    await dhanIV(account, "IDX_I:13", dates);
    await expect(dhanIV(account, "IDX_I:13", dates)).rejects.toThrow(/rate limited/);
    expect(call).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.parse(at) + 3000);
    call.mockResolvedValueOnce(response({ status: "failure" })).mockResolvedValueOnce(response({ errorCode: "DH-901" }, 400));
    await expect(dhanIV(account, "IDX_I:13", dates)).rejects.toMatchObject({ expired: true });
  });

  it("enforces the client-wide limit of ten distinct underlyings every eight seconds", async () => {
    const account = credentials();
    call.mockImplementation(async () => dataResponse(dates));
    await Promise.all(Array.from({ length: 10 }, (_, i) => expiries(account, `NSE_EQ:${i + 1}`)));
    await expect(expiries(account, "NSE_EQ:11")).rejects.toThrow(/rate limited/);
    expect(call).toHaveBeenCalledTimes(10);
    vi.setSystemTime(Date.parse(at) + 8000);
    await expect(expiries(account, "NSE_EQ:11")).resolves.toEqual(dates);
  });

  it("validates both sides and rejects duplicate expiries before requesting data", async () => {
    await expect(dhanIV(credentials(), "IDX_I:13", [dates[0], dates[0]])).rejects.toBeInstanceOf(DhanError);
    expect(call).not.toHaveBeenCalled();
    call.mockImplementation(async () => dataResponse({ oc: { 100: strike(15, 19), 102: strike(0, 24) } }));
    await expect(dhanIV(credentials(), "IDX_I:13", dates)).rejects.toThrow(/too few valid IV points/);
  });

  it("bounds each surface to sixty actual strikes", async () => {
    const oc = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [70 + i, strike(15, 20)]));
    call.mockImplementation(async () => dataResponse({ oc, last_price: 105 }));
    const surface = await dhanIV(credentials(), "IDX_I:13", dates);
    for (const side of ["ce", "pe"] as const) {
      const rows = surface[side].rows;
      expect(rows).toHaveLength(120);
      expect(new Set(rows.map(([, price]) => price)).size).toBe(60);
      expect(rows.every(([, price, iv]) => oc[price][side].implied_volatility === iv)).toBe(true);
    }
  });
});
