import assert from "node:assert/strict";
import test from "node:test";
import { readMarket, validExpiry } from "./market-adapters.mjs";

process.env.GROWW_API_KEY = process.env.GROWW_API_SECRET = "fixture-groww";
process.env.KITE_API_KEY = process.env.KITE_ACCESS_TOKEN = "fixture-kite";

const at = "2026-01-06T04:00:00.000Z";
const now = () => Date.parse(at);
const groww = { kind: "depth", provider: "Groww", symbol: "NSE:ABC", levels: 2, maxAgeMs: 30_000 };
const kite = { ...groww, provider: "Zerodha" };
const depth = {
  buy: [{ price: 99, quantity: 7 }, { price: 0, quantity: 0 }, { price: 100, quantity: 4 }],
  sell: [{ price: 102, quantity: 8 }, { price: 101, quantity: 5 }],
};
const rows = [[100, 4, 101, 5], [99, 7, 102, 8]];
const growwPacket = payload => ({ status: "SUCCESS", payload });
// Answers the login, so each test only describes market data.
const session = reply => async (url, ...rest) => url.endsWith("/token/api/access") ? { token: "fixture-session" } : reply(url, ...rest);
const kitePacket = quote => ({ status: "success", data: { "NSE:ABC": quote } });

test("Groww keeps actual levels best first and timestamps the book at receipt", async () => {
  const result = await readMarket(groww, session(async (url, headers) => {
    assert.equal(url, "https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=ABC");
    assert.equal(headers.Authorization, "Bearer fixture-session");
    return growwPacket({ depth, last_trade_time: 1 });
  }), now);
  assert.deepEqual(result, { kind: "depth", provider: "Groww", symbol: groww.symbol, at, clock: "observed", rows });
});

test("Kite uses exchange quote time and caps depth to the configured number of levels", async () => {
  const result = await readMarket({ ...kite, levels: 1 }, async (url, headers) => {
    assert.equal(url, "https://api.kite.trade/quote?i=NSE%3AABC");
    assert.equal(headers.Authorization, "token fixture-kite:fixture-kite");
    return kitePacket({ depth, timestamp: "2026-01-06 09:29:58", last_trade_time: "2026-01-06 09:00:00" });
  }, now);
  assert.deepEqual(result, { kind: "depth", provider: "Zerodha", symbol: kite.symbol,
    at: "2026-01-06T03:59:58.000Z", clock: "exchange", rows: [rows[0]] });
});

test("depth drops stale, future, crossed, malformed, one-sided and wrong-symbol quotes", async () => {
  await assert.rejects(readMarket(kite, async () => kitePacket({ depth, timestamp: "2026-01-06 09:29:29" }), now), /freshness/);
  await assert.rejects(readMarket(kite, async () => kitePacket({ depth, timestamp: "2026-01-06 09:30:03" }), now), /Future/);
  await assert.rejects(readMarket(groww, session(async () => growwPacket({ depth: { ...depth, sell: [{ price: 99, quantity: 4 }] } })), now), /spread/);
  await assert.rejects(readMarket(groww, session(async () => growwPacket({ depth: { ...depth, buy: [{ price: 99, quantity: Infinity }] } })), now), /Invalid/);
  await assert.rejects(readMarket(groww, session(async () => growwPacket({ depth: { ...depth, sell: [] } })), now), /spread/);
  await assert.rejects(readMarket({ ...groww, symbol: "NSE_EQ|456" }, session(async () => growwPacket({ depth })), now), /trading symbol/);
});

const iv = { kind: "iv", provider: "Groww", symbol: "NSE:NIFTY:PE", expiries: ["2026-01-07", "2026-01-08", "2026-01-15"], maxAgeMs: 90_000 };
const tick = (ce, pe) => ({ CE: { greeks: { iv: ce } }, PE: { greeks: { iv: pe } } });
const optionPacket = strikes => growwPacket({ underlying_ltp: 102, strikes });

test("Groww requests each live expiry, preserves one side's IV percentage and records the oldest receipt", async () => {
  const requests = [];
  let clock = Date.parse("2026-01-06T18:45:00Z");
  const result = await readMarket(iv, session(async url => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(pathname, "/v1/option-chain/exchange/NSE/underlying/NIFTY");
    const expiry = searchParams.get("expiry_date");
    requests.push(expiry);
    if (expiry === "2026-01-15") await new Promise(resolve => setImmediate(resolve));
    clock += 10;
    return optionPacket({ "102.500000": tick(31, 12.9), "100.000000": tick(32, 13.7), 104: tick(34, 0), 105: tick(33, "14") });
  }), () => clock);
  assert.deepEqual(requests, ["2026-01-08", "2026-01-15"]);
  assert.deepEqual(result, { kind: "iv", provider: "Groww", symbol: "NSE:NIFTY:PE", clock: "observed",
    at: "2026-01-06T18:45:00.010Z", rows: [[1, 100, 13.7], [1, 102.5, 12.9], [8, 100, 13.7], [8, 102.5, 12.9]] });
  assert.equal(validExpiry("2026-02-29"), false);
  assert.equal(validExpiry("2028-02-29"), true);
});

test("IV caps strikes and tenors without adding or converting observations", async () => {
  const expiries = Array.from({ length: 60 }, (_, i) => new Date(now() + (i + 1) * 86_400_000).toISOString().slice(0, 10));
  const oc = Object.fromEntries(Array.from({ length: 75 }, (_, i) => [65 + i, tick(19.5, 21)]));
  let active = 0;
  let peak = 0;
  const result = await readMarket({ ...iv, expiries, symbol: "NSE:NIFTY:CE" }, session(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return optionPacket(oc);
  }), now);
  assert.equal(result.rows.length, 3600);
  assert.equal(peak, 8);
  assert.equal(new Set(result.rows.map(([, strike]) => strike)).size, 60);
  assert.equal(new Set(result.rows.map(([days]) => days)).size, 60);
  assert.ok(result.rows.every(([, strike, value]) => oc[strike].CE.greeks.iv === value));
});

test("IV requires data across expiries and rejects duplicate strikes and failed chains", async () => {
  await assert.rejects(readMarket(iv, session(async () => optionPacket({ 100: tick(12, 16) })), now), /Insufficient/);
  await assert.rejects(readMarket(iv, session(async () => optionPacket({ 100: tick(12, 16), "100.0": tick(12, 16) })), now), /Duplicate/);
  await assert.rejects(readMarket(iv, session(async () => ({ status: "FAILURE", error: {} })), now), /request failed/);
});
