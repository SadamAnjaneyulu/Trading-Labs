import assert from "node:assert/strict";
import test from "node:test";
import { breezeFeed, breezeLogin, breezeStream } from "./breeze-feed.mjs";
import { readMarket } from "./market-adapters.mjs";

const at = "2026-01-06T04:00:00.000Z";
const seconds = Date.parse(at) / 1000;
const now = () => Date.parse(at);
function fakeSocket(joined) {
  const on = {};
  const add = (name, fn) => (on[name] ??= []).push(fn);
  return {
    socket: { on: add, once: add, emit: (name, value) => joined.push([name, value]), close() {}, connect() {}, connected: true },
    fire: (name, value) => on[name]?.forEach(fn => fn(value)),
  };
}
const config = message => ({ kind: "depth", provider: "ICICI Direct", symbol: "NSE:2885", levels: 5, maxAgeMs: 30_000, feed: () => message });

test("Breeze stream names follow the SDK's exchange numbers", () => {
  assert.deepEqual(["NSE:1", "NFO:2", "BSE:3", "BFO:4"].map(breezeStream), ["4.2!1", "4.2!2", "1.2!3", "8.2!4"]);
  assert.throws(() => breezeStream("MCX:1"));
});

test("each exchange's level layout gives the same book", async () => {
  const books = {
    "4.2!2885": [[99, 7, 3, "", 101, 5, 2, ""], [100, 4, 1, "", 102, 8, 4, ""]],
    "8.2!2885": [[99, 7, 3, 101, 5, 2], [100, 4, 1, 102, 8, 4]],
    "1.2!2885": [[99, 7, 101, 5], [100, 4, 102, 8]],
  };
  for (const [stream, levels] of Object.entries(books)) {
    const result = await readMarket(config([stream, seconds, levels]), undefined, now);
    assert.deepEqual(result.rows, [[100, 4, 101, 5], [99, 7, 102, 8]]);
    assert.equal(result.clock, "exchange");
    assert.equal(result.at, at);
  }
  await assert.rejects(readMarket(config(undefined), undefined, now), /No Breeze depth/);
  await assert.rejects(readMarket(config(["4.2!2885", seconds - 60, books["4.2!2885"]]), undefined, now), /freshness/);
});

test("the session is exchanged without the secret key", async () => {
  delete process.env.BREEZE_SESSION;
  process.env.BREEZE_API_SESSION = "123";
  process.env.BREEZE_KEY = "key";
  const auth = await breezeLogin(async (url, headers, body) => {
    assert.match(url, /customerdetails$/);
    assert.deepEqual(JSON.parse(body), { SessionToken: "123", AppKey: "key" });
    return { Success: { session_token: Buffer.from("AB1:999").toString("base64") } };
  });
  assert.deepEqual(auth, { user: "AB1", token: "999" });
});

test("the feed joins on every connect and keeps only its own stream", async () => {
  const handlers = {}, joined = [];
  const { socket, fire } = fakeSocket(joined);
  const opening = breezeFeed("NFO:51219", { login: async () => ({ user: "a", token: "b" }), connect: () => socket });
  await new Promise(resolve => setImmediate(resolve));
  fire("connect");
  const latest = await opening;
  fire("connect");
  Object.assign(handlers, { stock: message => fire("stock", message) });
  handlers.stock(["4.2!51219", seconds, []]);
  handlers.stock(["4.2!999", seconds, []]);
  assert.deepEqual(joined, [["join", "4.2!51219"], ["join", "4.2!51219"]]);
  assert.equal(latest()[0], "4.2!51219");
});

test("a refused stream says so instead of polling nothing", async () => {
  const { socket, fire } = fakeSocket([]);
  const opening = breezeFeed("NSE:1", { login: async () => ({ user: "a", token: "b" }), connect: () => socket });
  await new Promise(resolve => setImmediate(resolve));
  fire("connect_error", new Error("bad token"));
  await assert.rejects(opening, /bad token/);
});
