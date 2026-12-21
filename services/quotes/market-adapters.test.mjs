import assert from "node:assert/strict";
import test from "node:test";
import { readMarket, validExpiry } from "./market-adapters.mjs";

process.env.DHAN_CLIENT_ID = process.env.DHAN_ACCESS_TOKEN = "fixture-dhan";
process.env.KITE_API_KEY = process.env.KITE_ACCESS_TOKEN = "fixture-kite";

const at = "2026-01-06T04:00:00.000Z";
const now = () => Date.parse(at);
const dhan = { kind: "depth", provider: "Dhan", symbol: "NSE_EQ:123", levels: 2, maxAgeMs: 30_000 };
const kite = { ...dhan, provider: "Zerodha", symbol: "NSE:ABC" };
const depth = {
  buy: [{ price: 99, quantity: 7 }, { price: 0, quantity: 0 }, { price: 100, quantity: 4 }],
  sell: [{ price: 102, quantity: 8 }, { price: 101, quantity: 5 }],
};
const rows = [[100, 4, 101, 5], [99, 7, 102, 8]];
const dhanPacket = quote => ({ status: "success", data: { NSE_EQ: { 123: quote } } });
const kitePacket = quote => ({ status: "success", data: { "NSE:ABC": quote } });

test("Dhan keeps actual levels best first and timestamps a last-trade-only quote at receipt", async () => {
  const result = await readMarket(dhan, async (url, headers, body, method) => {
    assert.equal(url, "https://api.dhan.co/v2/marketfeed/quote");
    assert.equal(headers["client-id"], "fixture-dhan");
    assert.equal(method, "POST");
    assert.deepEqual(JSON.parse(body), { NSE_EQ: [123] });
    return dhanPacket({ depth, last_trade_time: "03-Jan-2026 09:30:00" });
  }, now);
  assert.deepEqual(result, { kind: "depth", provider: "Dhan", symbol: dhan.symbol, at, clock: "observed", rows });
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
  await assert.rejects(readMarket(dhan, async () => dhanPacket({ depth: { ...depth, sell: [{ price: 99, quantity: 4 }] } }), now), /spread/);
  await assert.rejects(readMarket(dhan, async () => dhanPacket({ depth: { ...depth, buy: [{ price: 99, quantity: Infinity }] } }), now), /Invalid/);
  await assert.rejects(readMarket(dhan, async () => dhanPacket({ depth: { ...depth, sell: [] } }), now), /spread/);
  await assert.rejects(readMarket({ ...dhan, symbol: "NSE_EQ:456" }, async () => dhanPacket({ depth }), now), /Missing/);
});

const iv = { kind: "iv", provider: "Dhan", symbol: "IDX_I:13:PE", expiries: ["2026-01-07", "2026-01-08", "2026-01-15"], maxAgeMs: 90_000 };
const tick = (ce, pe) => ({ ce: { implied_volatility: ce }, pe: { implied_volatility: pe } });
const optionPacket = oc => ({ status: "success", data: { last_price: 102, oc } });

test("Dhan requests each live expiry, preserves one side's IV percentage and records the oldest receipt", async () => {
  const requests = [];
  let clock = Date.parse("2026-01-06T18:45:00Z");
  const result = await readMarket(iv, async (url, headers, body, method) => {
    assert.equal(url, "https://api.dhan.co/v2/optionchain");
    assert.equal(headers["access-token"], "fixture-dhan");
    assert.equal(method, "POST");
    const request = JSON.parse(body);
    requests.push(request);
    if (request.Expiry === "2026-01-15") await new Promise(resolve => setImmediate(resolve));
    clock += 10;
    return optionPacket({ "102.500000": tick(31, 12.9), "100.000000": tick(32, 13.7), 104: tick(34, 0), 105: tick(33, "14") });
  }, () => clock);
  assert.deepEqual(requests, ["2026-01-08", "2026-01-15"].map(Expiry => ({ UnderlyingScrip: 13, UnderlyingSeg: "IDX_I", Expiry })));
  assert.deepEqual(result, { kind: "iv", provider: "Dhan", symbol: "IDX_I:13:PE", clock: "observed",
    at: "2026-01-06T18:45:00.010Z", rows: [[1, 100, 13.7], [1, 102.5, 12.9], [8, 100, 13.7], [8, 102.5, 12.9]] });
  assert.equal(validExpiry("2026-02-29"), false);
  assert.equal(validExpiry("2028-02-29"), true);
});

test("IV caps strikes and tenors without adding or converting observations", async () => {
  const expiries = Array.from({ length: 60 }, (_, i) => new Date(now() + (i + 1) * 86_400_000).toISOString().slice(0, 10));
  const oc = Object.fromEntries(Array.from({ length: 75 }, (_, i) => [65 + i, tick(19.5, 21)]));
  let active = 0;
  let peak = 0;
  const result = await readMarket({ ...iv, expiries, symbol: "IDX_I:13:CE" }, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return optionPacket(oc);
  }, now);
  assert.equal(result.rows.length, 3600);
  assert.equal(peak, 8);
  assert.equal(new Set(result.rows.map(([, strike]) => strike)).size, 60);
  assert.equal(new Set(result.rows.map(([days]) => days)).size, 60);
  assert.ok(result.rows.every(([, strike, value]) => oc[strike].ce.implied_volatility === value));
});

test("IV requires data across expiries and rejects duplicate strikes and failed chains", async () => {
  await assert.rejects(readMarket(iv, async () => optionPacket({ 100: tick(12, 16) }), now), /Insufficient/);
  await assert.rejects(readMarket(iv, async () => optionPacket({ 100: tick(12, 16), "100.0": tick(12, 16) }), now), /Duplicate/);
  await assert.rejects(readMarket(iv, async () => ({ status: "failure", data: { oc: {} } }), now), /request failed/);
});
