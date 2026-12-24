import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brokers/http", async (original) => ({ ...(await original<typeof import("@/lib/brokers/http")>()), request }));
import { ADAPTERS } from "@/lib/brokers/adapters";
import { redirectUri } from "@/lib/brokers/flow";
import { stamp } from "@/lib/brokers/parse";
import { openFor, sealFor } from "@/lib/brokers/vault";
import { BROKER_IDS } from "@/lib/brokers/types";

vi.mock("@/lib/db", () => ({ db: {} }));

const now = new Date("2026-12-22T05:00:00Z"); // 10:30 IST
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const ok = (data: unknown) => ({ status: 200, data });
/** Answers by the path of the address called. */
const replies = (byPath: Record<string, unknown>) => request.mockImplementation(async (url: string) => {
  const path = new URL(url).pathname;
  if (!(path in byPath)) throw new Error(`unexpected call to ${path}`);
  const value = byPath[path];
  return value && typeof value === "object" && "status" in value && "data" in value ? value : ok(value);
});

beforeEach(() => { request.mockReset(); });

describe("Zerodha", () => {
  it("signs the token exchange and ends the login at 6 AM IST", async () => {
    replies({ "/session/token": { data: { access_token: "at-1", user_id: "AB1234" } } });
    const opened = await ADAPTERS.zerodha.open({ key: "k", secret: "s" }, { code: "rt" }, now);
    expect(new URLSearchParams(request.mock.calls[0][1].body).get("checksum")).toBe(sha("krts"));
    expect(opened).toEqual({ session: { token: "at-1" }, account: "AB1234", endsAt: new Date("2026-12-23T00:30:00Z") });
  });

  it("counts unsettled, pledged and margin funded shares", async () => {
    replies({
      "/portfolio/holdings": { data: [{ tradingsymbol: "INFY", exchange: "NSE", quantity: 2, t1_quantity: 3, collateral_quantity: 5, average_price: 100, last_price: 110, mtf: { quantity: 4, average_price: 90 } }] },
      "/portfolio/positions": { data: { net: [{ tradingsymbol: "NIFTY26DECFUT", exchange: "NFO", product: "NRML", quantity: -65, average_price: 25000, last_price: 24900, pnl: 6500 }] } },
      "/user/margins": { data: { equity: { net: 1000, utilised: { debits: 200 } } } },
      "/orders": { data: [
        { order_id: "1", tradingsymbol: "INFY", exchange: "NSE", product: "CNC", transaction_type: "BUY", order_type: "MARKET", quantity: 2, filled_quantity: 2, price: 0, average_price: 110, status: "COMPLETE", order_timestamp: "2026-12-22 09:20:01", status_message: null },
        { order_id: "2", tradingsymbol: "TCS", exchange: "NSE", product: "MIS", transaction_type: "SELL", order_type: "LIMIT", quantity: 1, filled_quantity: 0, price: 3000, average_price: 0, status: "REJECTED", order_timestamp: "2026-12-22 10:01:00", status_message: "Insufficient funds." },
      ] },
    });
    const p = await ADAPTERS.zerodha.portfolio({ key: "k" }, { token: "at" }, now);
    expect(p.holdings).toEqual([
      { symbol: "INFY", exchange: "NSE", product: "", quantity: 10, average: 100, last: 110, pnl: 100 },
      { symbol: "INFY", exchange: "NSE", product: "MTF", quantity: 4, average: 90, last: 110, pnl: 80 },
    ]);
    expect(p.positions![0].pnl).toBe(6500);
    expect(p.funds).toEqual([{ label: "Available to trade", value: 1000 }, { label: "Margin in use", value: 200 }]);
    // Newest first, and only an order that did not go through keeps the broker's reason.
    expect(p.orders).toEqual([
      { id: "2", symbol: "TCS", exchange: "NSE", product: "MIS", side: "Sell", type: "LIMIT", quantity: 1, filled: 0, price: 3000, average: null, status: "Rejected", at: "2026-12-22 10:01:00", note: "Insufficient funds." },
      { id: "1", symbol: "INFY", exchange: "NSE", product: "CNC", side: "Buy", type: "MARKET", quantity: 2, filled: 2, price: null, average: 110, status: "Complete", at: "2026-12-22 09:20:01", note: "" },
    ]);
  });

  it("ends the login when every part is refused, and keeps the rest when one part fails", async () => {
    request.mockResolvedValue({ status: 403, data: { message: "Token expired" } });
    await expect(ADAPTERS.zerodha.portfolio({ key: "k" }, { token: "at" }, now)).rejects.toMatchObject({ login: true });
    replies({ "/portfolio/holdings": { data: [] }, "/portfolio/positions": { data: { net: [] } }, "/user/margins": { status: 500, data: undefined }, "/orders": { data: [] } });
    const p = await ADAPTERS.zerodha.portfolio({ key: "k" }, { token: "at" }, now);
    expect([p.holdings, p.positions, p.funds]).toEqual([[], [], null]);
    expect(p.notes).toEqual(["Funds could not be read. Zerodha refused the request."]);
  });
});

it("Upstox sends the same redirect URL it logged in with and ends at 3:30 AM IST", async () => {
  replies({ "/v2/login/authorization/token": { access_token: "at", user_id: "U1" } });
  const opened = await ADAPTERS.upstox.open({ key: "k", secret: "s" }, { code: "c", redirectUri: "https://x.test/cb" }, now);
  expect(new URLSearchParams(request.mock.calls[0][1].body).get("redirect_uri")).toBe("https://x.test/cb");
  expect(opened.endsAt).toEqual(new Date("2026-12-22T22:00:00Z"));
});

describe("Dhan", () => {
  const holdings = [{ exchange: "ALL", tradingSymbol: "HDFCBANK", securityId: "1333", totalQty: 10, avgCostPrice: 1500 }];

  it("reads the expiry Dhan states in Indian time", async () => {
    replies({ "/v2/profile": { dhanClientId: "1100", tokenValidity: "23/12/2026 09:30", dataPlan: "Deactive" } });
    const opened = await ADAPTERS.dhan.open({}, { code: "tok" }, now);
    expect(opened.endsAt).toEqual(new Date("2026-12-23T04:00:00Z"));
    expect(opened.session).toEqual({ token: "tok", clientId: "1100", dataPlan: false });
  });

  it("shows cost only without the Data API plan, and prices with it", async () => {
    replies({ "/v2/holdings": holdings, "/v2/positions": [], "/v2/fundlimit": { availabelBalance: 5 } });
    const without = await ADAPTERS.dhan.portfolio({}, { token: "t", dataPlan: false }, now);
    expect(without.holdings![0]).toMatchObject({ average: 1500, last: null, pnl: null });
    expect(without.notes[0]).toMatch(/Data API/);

    replies({ "/v2/holdings": holdings, "/v2/positions": [], "/v2/fundlimit": {}, "/v2/marketfeed/ltp": { data: { NSE_EQ: { "1333": { last_price: 1600 } } } } });
    const priced = await ADAPTERS.dhan.portfolio({}, { token: "t", clientId: "1100", dataPlan: true }, now);
    expect(priced.holdings![0]).toMatchObject({ last: 1600, pnl: 1000 });
  });

  it("treats the empty account error as an empty list", async () => {
    replies({ "/v2/holdings": { status: 500, data: { errorCode: "DH-1111" } }, "/v2/positions": [], "/v2/fundlimit": {} });
    expect((await ADAPTERS.dhan.portfolio({}, { token: "t" }, now)).holdings).toEqual([]);
  });
});

it("Groww prices holdings and adds booked to open profit on positions", async () => {
  replies({
    "/v1/holdings/user": { payload: { holdings: [{ trading_symbol: "TCS", quantity: 2, average_price: 3000 }] } },
    "/v1/positions/user": { payload: { positions: [{ trading_symbol: "SBIN", segment: "CASH", exchange: "NSE", product: "MIS", quantity: 10, net_price: 800, realised_pnl: 50 }] } },
    "/v1/margins/detail/user": { payload: { clear_cash: 100 } },
    "/v1/order/list": { payload: { order_list: [{ groww_order_id: "G1", trading_symbol: "SBIN", transaction_type: "BUY", order_status: "EXECUTED", quantity: 10, filled_quantity: 10, average_fill_price: 800, created_at: "2026-12-22T09:30:00" }] } },
    "/v1/live-data/ltp": { payload: { NSE_TCS: 3100, NSE_SBIN: 810 } },
  });
  const p = await ADAPTERS.groww.portfolio({}, { token: "t" }, now);
  expect(p.holdings![0]).toMatchObject({ last: 3100, pnl: 200 });
  expect(p.positions![0]).toMatchObject({ last: 810, pnl: 150 });
  // Both markets are asked for their orders.
  expect(request.mock.calls.filter(([url]) => url.includes("/order/list")).map(([url]) => new URL(url).searchParams.get("segment"))).toEqual(["CASH", "FNO"]);
  expect(p.orders![0]).toMatchObject({ side: "Buy", status: "Executed", average: 800, at: "2026-12-22 09:30:00" });
});

describe("ICICI Direct", () => {
  const session = { token: "st", apiSession: "as" };

  it("reads nothing without the secret key and says why", async () => {
    const p = await ADAPTERS.icici.portfolio({ key: "a" }, session, now);
    expect([p.holdings, p.positions, p.funds, p.orders]).toEqual([null, null, null, null]);
    expect(p.notes[0]).toMatch(/secret key/);
    expect(request).not.toHaveBeenCalled();
  });

  it("signs each request and joins demat quantity with price", async () => {
    replies({
      "/breezeapi/api/v1/dematholdings": { Status: 200, Success: [{ stock_code: "INFTEC", quantity: "4" }] },
      "/breezeapi/api/v1/portfolioholdings": { Status: 200, Success: [{ stock_code: "INFTEC", average_price: "1400", current_market_price: "1500" }] },
      "/breezeapi/api/v1/portfoliopositions": { Status: 500, Success: null, Error: "No Data Found" },
      "/breezeapi/api/v1/funds": { Status: 200, Success: { total_bank_balance: 10 } },
      "/breezeapi/api/v1/order": { Status: 200, Success: [{ order_id: "I1", exchange_code: "NFO", stock_code: "NIFTY", action: "Sell", order_type: "Limit", quantity: "65", price: "120.00", average_price: "0", pending_quantity: "0", cancelled_quantity: "0", status: "Rejected", order_datetime: "22-Dec-2026 09:26", expiry_date: "29-Dec-2026", right: "Call", strike_price: 24500 }] },
    });
    const p = await ADAPTERS.icici.portfolio({ key: "a", secret: "sec" }, session, now);
    expect(p.holdings![0]).toMatchObject({ quantity: 4, average: 1400, last: 1500, pnl: 400 });
    expect(p.positions).toEqual([]);
    // A rejected order has nothing filled, even though nothing is pending or cancelled either.
    expect(p.orders![0]).toMatchObject({ symbol: "NIFTY 29-Dec-2026 24500 Call", side: "Sell", quantity: 65, filled: 0, at: "2026-12-22 09:26:00" });
    const { headers, body } = request.mock.calls[0][1];
    expect(headers["X-Checksum"]).toBe("token " + sha("2026-12-22T05:00:00.000Z" + body + "sec"));
  });
});

it("never places, changes or cancels an order: order books are only ever read with GET", async () => {
  // Every broker takes a new order as a POST to the same address its order list is read from.
  const ORDER_BOOKS = ["/orders", "/v2/order/retrieve-all", "/v2/orders", "/v1/order/list", "/breezeapi/api/v1/order"];
  request.mockResolvedValue(ok({ data: {}, payload: {}, Status: 200, Success: [], dhanClientId: "1" }));
  for (const id of BROKER_IDS) {
    if (id === "groww") continue; // its login is covered by growwVendor's own tests
    await ADAPTERS[id].open({ key: "k", secret: "s" }, { code: "c", redirectUri: "https://x.test/cb" }, now).catch(() => {});
    await ADAPTERS[id].portfolio({ key: "k", secret: "s" }, { token: "t", dataPlan: true }, now).catch(() => {});
  }
  await ADAPTERS.groww.portfolio({}, { token: "t" }, now);
  const calls = request.mock.calls.map(([url, init]) => ({ path: new URL(url).pathname, method: init?.method ?? "GET" }));
  expect(calls.length).toBeGreaterThan(20);
  for (const { path, method } of calls) {
    if (ORDER_BOOKS.includes(path)) expect(`${method} ${path}`).toBe(`GET ${path}`);
    else expect(path).not.toMatch(/order|gtt|trade(s|book)?$|convert|transfer|exit|squareoff/i);
  }
});

it("binds saved keys to one user and one broker", () => {
  vi.stubEnv("BROKER_ENCRYPTION_KEY", "fixture-only-server-key");
  const sealed = sealFor("u1", "zerodha", { key: "fixture-key" });
  expect(sealed).not.toContain("fixture-key");
  expect(openFor("u1", "zerodha", sealed)).toEqual({ key: "fixture-key" });
  expect(() => openFor("u2", "zerodha", sealed)).toThrow();
  expect(() => openFor("u1", "upstox", sealed)).toThrow();
  vi.unstubAllEnvs();
});

it("builds the redirect URL from the address the visitor used", () => {
  const h = new Headers({ "x-forwarded-host": "labs.example", "x-forwarded-proto": "https" });
  expect(redirectUri(h, "upstox")).toBe("https://labs.example/api/brokers/callback/upstox");
});

it("reads each broker's way of writing an order time", () => {
  expect(stamp("2026-12-22 09:20:01")).toBe("2026-12-22 09:20:01");
  expect(stamp("2026-12-22T09:20:01")).toBe("2026-12-22 09:20:01");
  expect(stamp("2026-12-22T04:00:00Z")).toBe("2026-12-22 09:30:00");
  expect(stamp("22-Dec-2026 09:26")).toBe("2026-12-22 09:26:00");
  expect(stamp("22-Dec-2026")).toBe("22-Dec-2026");
  expect(stamp(null)).toBe("");
});
