import test from "node:test";
import assert from "node:assert/strict";
import { normalize, poll } from "./adapters.mjs";

const at = "2026-01-06T04:00:00.000Z";
const depth = { buy: [{ price: 100 }], sell: [{ price: 101 }] };
const expected = { bid: 100, ask: 101, at };
test("Dhan posts a security ID list to the quote endpoint", async () => {
  process.env.DHAN_CLIENT_ID = process.env.DHAN_ACCESS_TOKEN = "demo";
  assert.deepEqual(await poll("Dhan", "NSE_EQ:123", async (url, headers, body, method) => {
    assert.equal(method, "POST"); assert.equal(url, "https://api.dhan.co/v2/marketfeed/quote");
    assert.deepEqual(JSON.parse(body), { NSE_EQ: [123] });
    return { data: { NSE_EQ: { 123: { depth, last_trade_time: "06-Jan-2026 09:30:00" } } } };
  }), expected);
});
test("Kite and Breeze use India exchange time", () => {
  assert.deepEqual(normalize("Zerodha", "NSE:ABC", { data: { "NSE:ABC": { timestamp: "2026-01-06 09:30:00", depth } } }), expected);
  assert.deepEqual(normalize("ICICI Direct", "NSE|ABC|cash", { Success: [{ stock_code: "ABC", exchange_code: "NSE", best_bid_price: "100", best_offer_price: 101, ltt: "06-Jan-2026 09:30:00" }] }), expected);
});
test("ProjectX requires the requested contract and a valid spread", () => {
  const p = { contractId: "CON", data: { bestBid: 100, bestAsk: 101, timestamp: at } };
  assert.deepEqual(normalize("ProjectX", "CON", p), expected);
  assert.throws(() => normalize("ProjectX", "other", p));
  p.data.bestBid = 102;
  assert.throws(() => normalize("ProjectX", "CON", p));
});
