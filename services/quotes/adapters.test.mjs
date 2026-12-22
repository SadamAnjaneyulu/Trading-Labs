import test from "node:test";
import assert from "node:assert/strict";
import { normalize, poll } from "./adapters.mjs";

const at = "2026-01-06T04:00:00.000Z";
const depth = { buy: [{ price: 100 }], sell: [{ price: 101 }] };
const expected = { bid: 100, ask: 101, at };
test("Groww logs in once, shares the session and logs in again after a refusal", async () => {
  process.env.GROWW_API_KEY = "fixture-key"; process.env.GROWW_API_SECRET = "fixture-secret";
  let logins = 0, refuse = false;
  const call = async (url, headers, body, method) => {
    assert.ok(!JSON.stringify([url, headers, body]).includes("fixture-secret"));
    if (url.endsWith("/token/api/access")) {
      assert.equal(method, "POST"); assert.equal(headers.Authorization, "Bearer fixture-key");
      assert.match(JSON.parse(body).checksum, /^[0-9a-f]{64}$/);
      return { token: "session-" + ++logins };
    }
    if (refuse) throw new Error("HTTP 401");
    assert.equal(url, "https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=FNO&trading_symbol=NIFTY26JANFUT");
    assert.equal(headers.Authorization, "Bearer session-" + logins);
    return { status: "SUCCESS", payload: { depth, last_trade_time: Date.parse(at) } };
  };
  const read = () => poll("Groww", "NSE:NIFTY26JANFUT", call);
  assert.deepEqual(await Promise.all([read(), read()]), [expected, expected]);
  assert.equal(logins, 1);
  refuse = true;
  await assert.rejects(read(), /401/);
  refuse = false;
  assert.deepEqual(await read(), expected);
  assert.equal(logins, 2);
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
