import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { applyMessage, isoDay, liveCentre, market, movedPast, nearStrikes, openExpiries, readCloses, readContracts, readShares, searchShares, streamName, unzip } from "../live/breeze";
import { openStream, streamAuth } from "../live/breezeStream";
import { buildSlices, nearest, parseSymbol, readCandles, readDepth, readSummary } from "../live/deribitOptions";
import { atTheMoney, curveTrust, hestonTrust, mergeChain, mispricings, sideImbalance, surface, withQuotes } from "../live/view";
import type { Analysis, AnalyzedSlice, Quote, Row } from "../live/types";

/** A one file zip, deflated, as small as the format allows. */
function zipOf(name: string, text: string) {
  const body = deflateRawSync(Buffer.from(text)), file = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(body.length, 18); local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(body.length, 20); central.writeUInt16LE(file.length, 28);
  const start = Buffer.concat([local, file, body]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(start.length, 16);
  return Buffer.concat([start, central, file, end]);
}

const csv = [
  '"Token","InstrumentName","ShortName","Series","ExpiryDate","StrikePrice","OptionType"',
  '"101","OPTIDX","NIFTY","OPTION","24-Dec-2026","24000","CE"',
  '"102","OPTIDX","NIFTY","OPTION","24-Dec-2026","24000","PE"',
  '"103","OPTIDX","NIFTY","OPTION","31-Dec-2026","24500","CE"',
  '"104","FUTIDX","NIFTY","FUTURE","31-Dec-2026","0","XX"',
  '"105","OPTIDX","CNXBAN","OPTION","31-Dec-2026","52000","CE"',
].join("\r\n");

describe("ICICI Breeze instrument list", () => {
  it("reads a file out of the zip", () => {
    expect(unzip(zipOf("FONSEScripMaster.txt", csv), (f) => f.endsWith("ScripMaster.txt"))).toBe(csv);
    expect(() => unzip(zipOf("other.txt", "x"), () => false)).toThrow(/expected list/);
    expect(() => unzip(Buffer.from("not a zip at all, only some text here"), () => true)).toThrow(/not a zip/);
  });

  it("keeps the options of one underlying", () => {
    const list = readContracts(csv, "NIFTY");
    expect(list.map((c) => [c.token, c.expiry, c.strike, c.right])).toEqual([
      ["101", "2026-12-24", 24000, "C"], ["102", "2026-12-24", 24000, "P"], ["103", "2026-12-31", 24500, "C"]]);
    expect(openExpiries(list, new Date("2026-12-24T09:00:00Z"))).toEqual(["2026-12-24", "2026-12-31"]);
    // 15:30 IST is 10:00 UTC.
    expect(openExpiries(list, new Date("2026-12-24T10:00:00Z"))).toEqual(["2026-12-31"]);
    expect(isoDay("3-Jan-2027")).toBe("2027-01-03");
    expect(isoDay("2027-01-03")).toBe("");
  });

  it("takes the strikes around the price", () => {
    const list = [1, 2, 3, 4, 5, 6].map((strike) => ({ token: String(strike), expiry: "d", strike, right: "C" as const }));
    expect(nearStrikes(list, "d", 3.5, 1).map((c) => c.strike)).toEqual([3, 4, 5]);
    expect(nearStrikes(list, "d", 99, 1).map((c) => c.strike)).toEqual([5, 6]);
  });

  it("follows the underlying from the option prices", () => {
    const q = (strike: number, right: "C" | "P", mid: number): Quote => ({ strike, right, bid: mid - 1, ask: mid + 1 });
    // Deep quotes only, as after a gap: parity still gives the level.
    expect(liveCentre([q(100, "C", 32), q(100, "P", 2), q(110, "C", 24), q(110, "P", 4), { strike: 120, right: "C" }])).toBe(130);
    expect(liveCentre([q(100, "C", 5)])).toBeNull();
    const list = [100, 110, 120, 130, 140].map((strike) => ({ token: String(strike), expiry: "d", strike, right: "C" as const }));
    expect(movedPast(list, "d", 100, 130, 2)).toBe(true);
    expect(movedPast(list, "d", 130, 100, 2)).toBe(true);
    expect(movedPast(list, "d", 100, 121, 2)).toBe(false);
  });

  it("knows Sensex trades on BSE", () => {
    expect(market("BSESEN")).toMatchObject({ options: "BFO", cash: "BSE" });
    expect(market("NIFTY")).toMatchObject({ options: "NFO", cash: "NSE" });
    expect(streamName("BFO", "depth", "7")).toBe("8.2!7");
  });
});

describe("ICICI Breeze stream messages", () => {
  const quoteMessage = (name: string) => [name, 0, 101, 0, 0, 0, 100.5, 75, 101.5, 150, 0, 0, 5000, 10, 900, 0, 0, 0, 0, 0, 0, 0, 0];

  it("reads a derivative quote", () => {
    const quote: Quote = { strike: 1, right: "C" };
    expect(applyMessage(quote, quoteMessage("4.1!101"))).toBe(true);
    expect(quote).toMatchObject({ ltp: 101, bid: 100.5, bid_size: 75, ask: 101.5, ask_size: 150, oi: 5000, volume: 900 });
    expect(applyMessage(quote, ["4.1!101", 1])).toBe(false);
  });

  it("reads the change in open interest, with its sign, and the previous close", () => {
    const quote: Quote = { strike: 1, right: "C" }, message = quoteMessage("4.1!101");
    message[13] = -250;
    message[22] = 96.5;
    applyMessage(quote, message);
    expect(quote).toMatchObject({ oi: 5000, oi_change: -250, prev: 96.5 });
  });

  it("reads the five level book, whose columns differ on BSE", () => {
    const nse: Quote = { strike: 1, right: "C" }, bse: Quote = { strike: 1, right: "C" };
    applyMessage(nse, ["4.2!101", 0, [[100, 50, 2, "", 101, 25, 1, ""], [99, 10, 1, "", 102, 5, 1, ""]]]);
    applyMessage(bse, ["8.2!101", 0, [[100, 50, 2, 101, 25, 1]]]);
    expect(nse.depth).toEqual([[100, 50, 101, 25], [99, 10, 102, 5]]);
    expect(nse).toMatchObject({ bid: 100, ask: 101, bid_size: 50, ask_size: 25 });
    expect(bse.depth).toEqual([[100, 50, 101, 25]]);
  });

  it("uses only completed days for the closes", () => {
    const rows = [{ datetime: "2026-12-21 00:00:00", close: "10" }, { datetime: "2026-12-18 00:00:00", close: 9 },
      { datetime: "2026-12-22 00:00:00", close: 11 }, { datetime: "bad", close: 1 }];
    expect(readCloses(rows, new Date("2026-12-22T06:00:00Z"))).toEqual({ closes: [9, 10], first: "2026-12-18", last: "2026-12-21" });
  });

  it("hands over only what spoke since the last ask, and times ICICI's books", async () => {
    const handlers = new Map<string, (arg?: unknown) => void>();
    const socket = {
      connected: true,
      on: (e: string, f: (arg?: unknown) => void) => handlers.set(e, f),
      once: (e: string, f: () => void) => { if (e === "connect") queueMicrotask(f); },
      emit: () => {}, connect: () => {}, close: () => {},
    };
    const feed = await openStream("NFO", [{ contract: { token: "101", expiry: "2026-12-24", strike: 24000, right: "C" }, depth: true }],
      Buffer.from("USER1:abc123").toString("base64"), (() => socket) as never);
    handlers.get("stock")!(quoteMessage("4.1!101"));
    expect(feed.changes().slices[0].quotes).toHaveLength(1);
    expect(feed.changes().slices).toEqual([]);
    handlers.get("stock")!(["4.2!101", Date.now() / 1000 - 3, [[100, 75, 1, 0, 101, 50, 1, 0]]]);
    expect(feed.changes().slices[0].quotes[0].depth).toEqual([[100, 75, 101, 50]]);
    expect(feed.state().lag).toBeGreaterThan(2.5);
    expect(feed.state().lag).toBeLessThan(4);
  });

  it("watches the index on the same socket and keeps it out of the chain", async () => {
    const handlers = new Map<string, (arg?: unknown) => void>(), joined: string[] = [];
    const socket = {
      connected: true,
      on: (e: string, f: (arg?: unknown) => void) => handlers.set(e, f),
      once: (e: string, f: () => void) => { if (e === "connect") queueMicrotask(() => { handlers.get("connect")?.(); f(); }); },
      emit: (event: string, name: string) => { if (event === "join") joined.push(name); }, connect: () => {}, close: () => {},
    };
    const feed = await openStream("NFO", [], Buffer.from("USER1:abc123").toString("base64"), (() => socket) as never, "NIFTY 50");
    expect(joined).toEqual(["4.1!NIFTY 50"]);
    expect(feed.index()).toBeNull();
    handlers.get("stock")!(["4.1!NIFTY 50", 24748.7, 25006.2]);
    expect(feed.index()).toMatchObject({ price: 25006.2 });
    expect(feed.state()).toMatchObject({ contracts: 0, heard: 0, unknown: 0 });
    expect(feed.changes().slices).toEqual([]);
  });

  it("joins every stream and reports what has been heard", async () => {
    const handlers = new Map<string, (arg?: unknown) => void>(), joined: string[] = [], left: string[] = [];
    const socket = {
      connected: true,
      on: (e: string, f: (arg?: unknown) => void) => handlers.set(e, f),
      once: (e: string, f: () => void) => { if (e === "connect") queueMicrotask(() => { handlers.get("connect")?.(); f(); }); },
      emit: (event: string, name: string) => (event === "join" ? joined : left).push(name),
      connect: () => {}, close: () => {},
    };
    const token = Buffer.from("USER1:abc123").toString("base64");
    expect(streamAuth(token)).toEqual({ user: "USER1", token: "abc123" });
    expect(() => streamAuth("bm9jb2xvbg==")).toThrow(/Log in again/);
    const feed = await openStream("NFO", [
      { contract: { token: "101", expiry: "2026-12-24", strike: 24000, right: "C" }, depth: true },
      { contract: { token: "102", expiry: "2026-12-24", strike: 24000, right: "P" }, depth: false },
    ], token, (() => socket) as never);
    expect(joined).toEqual(["4.1!101", "4.2!101", "4.1!102"]);
    expect(feed.state().chain.slices).toEqual([]);
    handlers.get("stock")!(quoteMessage("4.1!101"));
    handlers.get("stock")!(quoteMessage("4.1!999"));
    const state = feed.state();
    expect(state).toMatchObject({ heard: 1, contracts: 2, messages: 1, unknown: 0, lag: null });
    expect(state.chain.slices[0].expiry).toBe("2026-12-24T15:30:00+05:30");
    expect(state.chain.slices[0].quotes).toHaveLength(1);

    // Moving the window keeps what a retained contract has said and swaps the rest.
    joined.length = 0;
    feed.watch([
      { contract: { token: "101", expiry: "2026-12-24", strike: 24000, right: "C" }, depth: true },
      { contract: { token: "103", expiry: "2026-12-24", strike: 24050, right: "C" }, depth: false },
    ]);
    expect([joined, left]).toEqual([["4.1!103"], ["4.1!102"]]);
    expect(feed.subscribed()).toBe(3);
    expect(feed.state()).toMatchObject({ heard: 1, contracts: 2 });
    expect(feed.state().chain.slices[0].quotes[0].ltp).toBe(101);
    const now = vi.spyOn(Date, "now").mockReturnValue(state.last + 20_000);
    try {
      expect(feed.state().chain.at).toBe(state.chain.at);
      now.mockReturnValue(state.last + 31_000);
      expect(feed.state().chain.slices).toEqual([]);
      handlers.get("stock")!(quoteMessage("4.1!101"));
      expect(feed.state().heard).toBe(1);
      handlers.get("disconnect")!("transport close");
      expect(feed.state().heard).toBe(0);
    } finally { now.mockRestore(); }
  });
});

describe("Deribit options", () => {
  it("reads both kinds of name and drops expired ones", () => {
    expect(parseSymbol("BTC-25DEC26-90000-C")).toMatchObject({ base: "BTC", expiry: "2026-12-25T08:00:00Z", strike: 90000, right: "C" });
    expect(parseSymbol("XRP_USDC-5JAN27-2d5-P")).toMatchObject({ base: "XRP", expiry: "2027-01-05T08:00:00Z", strike: 2.5, right: "P" });
    expect(parseSymbol("BTC-PERPETUAL")).toBeNull();
    expect(parseSymbol("BTC-31FEB27-100-C")).toBeNull();
    const quotes = readSummary([
      { instrument_name: "BTC-25DEC26-90000-C", bid_price: 0.01, ask_price: null, last: 0.011, volume: 2, open_interest: 9 },
      { instrument_name: "BTC-1JAN26-90000-C", bid_price: 0.01 },
      { instrument_name: "ETH-25DEC26-3000-C", bid_price: 0.01 },
    ], "BTC", 100_000, Date.parse("2026-12-22T00:00:00Z"));
    expect(quotes).toHaveLength(1);
    // Quoted in BTC, shown in US dollars at the index price.
    expect(quotes[0]).toMatchObject({ bid: 1000, ask: undefined, ltp: 1100, volume: 2, oi: 9 });
  });

  it("pairs the two sides of a book, best first, in dollars", () => {
    expect(readDepth({ bids: [[9, 1], [10, 2]], asks: [[11, 3]] })).toEqual([[10, 2, 11, 3], [9, 1, 0, 0]]);
    expect(readDepth({ bids: [[0.5, 1]], asks: [] }, 10)).toEqual([[5, 1, 0, 0]]);
    expect(readDepth({})).toEqual([]);
  });

  it("builds slices with books where they were read", () => {
    const quotes = readSummary([50, 90, 100, 110, 200].map((k) => ({ instrument_name: `BTC-25DEC26-${k}-C`, bid_price: 1, ask_price: 2 })), "BTC", 1, 0);
    expect(nearest(quotes, "2026-12-25T08:00:00Z", 100, 1).map((q) => q.strike)).toEqual([90, 100, 110]);
    const [slice] = buildSlices(quotes, ["2026-12-25T08:00:00Z"], new Map([["BTC-25DEC26-100-C", [[1.5, 4, 1.7, 6]]]]), 100);
    expect(slice.quotes.map((q) => q.strike)).toEqual([90, 100, 110]);
    expect(slice.quotes[1]).toMatchObject({ bid: 1.5, ask: 1.7, bid_size: 4, ask_size: 6 });
  });

  it("uses only finished daily bars, each day once", () => {
    const bar = (day: string, close: number) => [Date.parse(day) / 1000, 0, 0, 0, close, 0];
    expect(readCandles([bar("2026-12-22", 7), bar("2026-12-21", 6), bar("2026-12-20", 5), bar("2026-12-20", 5)], Date.parse("2026-12-22T12:00:00Z")))
      .toMatchObject({ closes: [5, 6], first: "2026-12-20", last: "2026-12-21", source: "Coinbase daily bars" });
  });
});

describe("what the page reads off an analysis", () => {
  const row = (strike: number, beyond: boolean): Row => ({
    strike, iv: 0.2, otm: "C", put: null,
    call: { mid: 1, iv: 0.2, bid_size: 30, ask_size: 10 },
    fair: { price: 1, iv: 0.2, mispricing: 0.1, half_spread: 0.2, beyond_spread: beyond, iv_points: 0.1 },
    model: { price: 1, iv: 0.2, mispricing: 0.1, half_spread: 0.2, beyond_spread: beyond, iv_points: 0.1 },
  });
  const slice = (expiry: string, T: number, beyond: number): AnalyzedSlice => ({
    expiry, T, forward: 101, forward_strikes: 3, atm_iv: 0.2, curve: { quotes: 8, rmse_vol_points: 0.1 },
    rows: [90, 100, 110].map((k, i) => row(k, i < beyond)),
  });
  const analysis = (beyond: number): Analysis => ({
    at: "", rate: 0, skipped: [], heston_skipped: null, slices: [slice("a", 0.02, beyond), slice("b", 0.1, beyond)],
    heston: { params: { v0: 0.04, kappa: 2, theta: 0.04, xi: 0.5, rho: -0.5 }, rmse_vol_points: 1, quotes: 6, expiries: 2, iterations: 3, at_bound: [], feller: true },
  });

  it("finds the money, the imbalance and a surface", () => {
    expect(atTheMoney(slice("a", 0.02, 0))!.strike).toBe(100);
    expect(sideImbalance(slice("a", 0.02, 0), "call")).toEqual({ value: 0.5, strikes: 3 });
    expect(sideImbalance(slice("a", 0.02, 0), "put")).toEqual({ value: null, strikes: 0 });
    expect(surface(analysis(0))).toMatchObject({ x: [90, 100, 110] });
    expect(surface({ ...analysis(0), slices: [slice("a", 0.02, 0)] })).toBeNull();
  });

  it("judges Heston apart from the curve, and leaves it out of Monte Carlo when it misses", () => {
    expect(hestonTrust(analysis(1), analysis(1).slices[0]).ok).toBe(true);
    const missing = analysis(2);
    expect(hestonTrust(missing, missing.slices[0]).why).toMatch(/leaves Heston out/);
    const off = analysis(0);
    off.slices[0].rows.forEach((r) => { r.model!.beyond_spread = true; });
    expect(curveTrust(off.slices[0]).ok).toBe(true);
    expect(hestonTrust(off, off.slices[0]).ok).toBe(false);
    expect(hestonTrust({ ...analysis(0), heston: { ...analysis(0).heston!, at_bound: ["xi"] } }, off.slices[0]).ok).toBe(false);
  });

  /** A slice whose fair curve misses each strike by `miss`, with half the bid ask gap `half`. */
  const curve = (quotes: [miss: number, half: number][]): AnalyzedSlice => ({
    ...slice("a", 0.02, 0),
    rows: quotes.map(([miss, half], i) => ({
      ...row(90 + i, false),
      fair: { price: 1, iv: 0.2, mispricing: miss, half_spread: half, beyond_spread: Math.abs(miss) > half, iv_points: miss },
    })),
  });

  it("trusts the curve when its typical miss is within half the typical bid ask gap", () => {
    // Four of five quotes are outside their own spread, yet the typical miss (0.2) is within the typical half gap (0.25).
    const tight = curveTrust(curve([[0.2, 0.25], [-0.2, 0.25], [0.2, 0.1], [0.3, 0.25], [2, 0.25]]));
    expect(tight.ok).toBe(true);
    const off = curveTrust(curve([[0.5, 0.25], [-0.5, 0.25], [0.1, 0.25]]));
    expect(off.ok).toBe(false);
    expect(off.why).toMatch(/not mispricing/);
    expect(curveTrust({ ...curve([[0, 1], [0, 1], [0, 1]]), curve: null }).ok).toBe(false);
  });

  it("flags only a quote outside its own spread and over three times the typical miss", () => {
    // Typical miss 0.1. 91 is past 3 times but inside its spread; 92 is outside its spread but not past 3 times.
    const s = curve([[0.1, 0.25], [0.6, 1], [0.28, 0.25], [-0.6, 0.25], [0.1, 0.25], [0.05, 0.25], [0.1, 0.25]]);
    expect(mispricings(s).beyond.map((r) => r.strike)).toEqual([93]);
  });
});

describe("searching Indian stocks in ICICI's list", () => {
  const list = readShares([
    '"Token", "ShortName", "Series", "CompanyName", "ExchangeCode"',
    '"3499","TATSTE","EQ","TATA STEEL LIMITED","TATASTEEL"',
    '"3456","TATMOT","EQ","TATA MOTORS LIMITED","TATAMOTORS"',
    '"25","ADAENT","EQ","ADANI ENTERPRISES LIMITED","ADANIENT"',
    '"999","SOMBND","N1","SOME BOND","SOMEBOND"',
  ].join("\r\n"));
  const found = (q: string) => searchShares(list, q).map((s) => s.code);

  it("finds a share by company name, NSE symbol or ICICI code, and leaves bonds out", () => {
    expect(list).toHaveLength(3);
    expect(found("tata steel")).toEqual(["TATSTE"]);
    expect(found("TATASTEEL")).toEqual(["TATSTE"]);
    expect(found("tatste")).toEqual(["TATSTE"]);
    expect(found("adani")).toEqual(["ADAENT"]);
    expect(found("tata").sort()).toEqual(["TATMOT", "TATSTE"]);
    expect(found("a")).toEqual([]);
  });

  it("refuses a list whose columns are not the ones expected", () => {
    expect(() => readShares("a,b\n1,2")).toThrow(/expected form/);
  });
});

describe("quotes that arrive between model runs", () => {
  const q = (strike: number, right: "C" | "P", bid: number): Quote => ({ strike, right, bid, ask: bid + 2, bid_size: 30, ask_size: 10 });

  it("replaces the contracts that spoke and keeps the rest", () => {
    const chain = { at: "1", slices: [{ expiry: "e", quotes: [q(100, "C", 5), q(100, "P", 6)] }] };
    const merged = mergeChain(chain, { at: "2", slices: [{ expiry: "e", quotes: [q(100, "P", 7), q(150, "C", 1)] }, { expiry: "f", quotes: [q(100, "C", 9)] }] });
    expect(merged.at).toBe("2");
    expect(merged.slices.map((s) => [s.expiry, s.quotes.map((x) => x.bid)])).toEqual([["e", [5, 7, 1]], ["f", [9]]]);
    expect(chain.slices[0].quotes[1].bid).toBe(6);
  });

  it("moves prices and book imbalance and leaves the model alone", () => {
    const slice = { expiry: "e", rows: [{ strike: 100, iv: 0.2, otm: "C", call: { bid: 1, ask: 2, mid: 1.5, iv: 0.2, delta: 0.5, oi: 900 }, put: null, model: { price: 1.4, mispricing: 0.1 } }] } as unknown as AnalyzedSlice;
    const [row] = withQuotes(slice, [{ strike: 100, right: "C", bid: 3, ask: 4, depth: [[3, 75, 4, 25]] }]).rows;
    expect(row.call).toMatchObject({ bid: 3, ask: 4, mid: 3.5, iv: 0.2, delta: 0.5, oi: 900, imbalance: 0.5, levels: 1 });
    expect(row.model).toEqual({ price: 1.4, mispricing: 0.1 });
    // A side that lost its bid must not keep the old one.
    expect(withQuotes(slice, [{ strike: 100, right: "C", ask: 4 }]).rows[0].call).toMatchObject({ bid: undefined, mid: null });
  });
});
