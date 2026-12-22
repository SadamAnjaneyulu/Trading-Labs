import { describe, expect, it } from "vitest";
import { parseRecording } from "../market";
import {
  bookStream, depthUrl, HEAT_ROWS, LocalBook, parseChange, parseTrade, priceStep, ranks, study, takeSample, toCsv, tradeStream, type Sample, type Snapshot,
} from "../orderbook";

type C = Parameters<LocalBook["apply"]>[0];
const change = (over: Partial<C>): C => ({ E: 0, U: 0, u: 0, b: [], a: [], ...over });
const snap = (id: number): Snapshot => ({ lastUpdateId: id, bids: [["100.50", "1"], ["100.00", "2"]], asks: [["101.00", "3"], ["102.00", "4"]] });

describe("order book", () => {
  it("builds the documented addresses", () => {
    expect(depthUrl("binance", "BTCUSDT")).toBe("https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=5000");
    expect(depthUrl("binance-perp", "BTCUSDT")).toBe("https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000");
    expect(bookStream("binance", "BTCUSDT")).toBe("wss://data-stream.binance.vision/ws/btcusdt@depth@100ms");
    expect(bookStream("binance-perp", "BTCUSDT")).toBe("wss://fstream.binance.com/public/ws/btcusdt@depth@100ms");
    expect(tradeStream("binance-perp", "BTCUSDT")).toBe("wss://fstream.binance.com/market/ws/btcusdt@aggTrade");
  });

  it("joins a futures snapshot to the stream and follows it", () => {
    const b = new LocalBook("binance-perp");
    b.apply(change({ U: 5, u: 9, pu: 4, b: [["100.50", "99"]] }));             // older than the snapshot
    b.apply(change({ U: 11, u: 20, pu: 9, b: [["100.50", "0"], ["100.40", "7"]] }));
    expect(b.load(snap(12))).toBe(true);
    expect(b.side("bids")).toEqual([[100.4, 7], [100, 2]]);
    expect(b.apply(change({ U: 30, u: 31, pu: 20, a: [["101.00", "5"]] }))).toBe(true);
    expect(b.side("asks")).toEqual([[101, 5], [102, 4]]);
    expect(b.decimals).toBe(1);
    expect(b.apply(change({ U: 40, u: 41, pu: 35 }))).toBe(false);              // 32 to 35 never arrived
    expect(b.synced).toBe(false);
  });

  it("checks spot numbering and refuses a snapshot older than the stream", () => {
    const b = new LocalBook("binance");
    b.apply(change({ U: 10, u: 12 }));
    expect(b.load(snap(5))).toBe(false);
    expect(b.load(snap(11))).toBe(true);
    expect(b.apply(change({ U: 13, u: 15 }))).toBe(true);
    expect(b.apply(change({ U: 17, u: 18 }))).toBe(false);
  });

  it("ignores levels beyond a cut off snapshot", () => {
    const b = new LocalBook("binance-perp");
    const many = (from: number, dir: number): [string, string][] => Array.from({ length: 1000 }, (_, i) => [(from + dir * i * 0.1).toFixed(1), "1"]);
    b.load({ lastUpdateId: 1, bids: many(1000, -1), asks: many(1000.1, 1) });
    expect([b.low, b.high]).toEqual([900.1, 1100]);
    b.apply(change({ U: 2, u: 2, pu: 1, b: [["500.0", "50"]] }));
    expect(b.side("bids").at(-1)).toEqual([900.1, 1]);
    const s = takeSample(b, 1, 5)!;
    expect(s.heat[HEAT_ROWS]).toBe(50);
    expect(s.heat[0]).toBeNaN();
    expect(s.band).toBeCloseTo(0, 5);
  });

  it("reads only this pair's messages, and names the side that crossed", () => {
    const m = { e: "depthUpdate", s: "BTCUSDT", b: [], a: [] };
    expect(parseChange(JSON.stringify(m), "BTCUSDT")).toEqual(m);
    for (const bad of [JSON.stringify({ ...m, s: "ETHUSDT" }), JSON.stringify({ ...m, e: "trade" }), "nope"]) expect(parseChange(bad, "BTCUSDT")).toBeNull();
    const t = { e: "aggTrade", s: "BTCUSDT", T: 5, q: "2", m: true };
    expect(parseTrade(JSON.stringify(t), "BTCUSDT")).toEqual({ at: 5, qty: 2, buy: false });
    expect(parseTrade(JSON.stringify({ ...t, q: "x" }), "BTCUSDT")).toBeNull();
  });

  it("picks round price steps no finer than the tick", () => {
    expect([priceStep(100, 50, 0.1), priceStep(0.0009, 50, 0.00001), priceStep(1, 50, 0.1), priceStep(260, 50, 0.01)]).toEqual([2, 0.00002, 0.1, 10]);
  });

  it("writes a recording the replay page accepts", () => {
    const b = new LocalBook("binance");
    b.load({ lastUpdateId: 1, bids: Array.from({ length: 25 }, (_, i) => [String(100 - i), "1"]), asks: Array.from({ length: 25 }, (_, i) => [String(101 + i), "2"]) });
    const csv = toCsv([1, 2, 3].map((s) => takeSample(b, 1_700_000_000 + s, 1)!));
    const frames = parseRecording("depth", csv);
    expect(frames).toHaveLength(3);
    expect(frames[0].rows[1]).toEqual([99, 1, 102, 2]);
  });
});

describe("signal test", () => {
  // A price that takes one step a second in the direction the best level leaned before it, or a random one.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const walk = (n: number, follow: boolean): Sample[] => {
    let mid = 1000;
    return Array.from({ length: n }, (_, sec) => {
      const best = 2 * random() - 1;
      const s = { sec, mid, bid: mid - 0.5, ask: mid + 0.5, best, top10: 2 * random() - 1, band: null, buy: random(), sell: random(), row0: 0, heat: new Float32Array(), levels: [] };
      mid += follow ? best / 10 : (random() - 0.5) / 10;
      return s;
    });
  };

  it("gives tied values the same rank", () => expect(ranks([3, 1, 3, 2])).toEqual([2.5, 0, 2.5, 1]));

  it("finds a planted link, only where it was planted", () => {
    const r = study(walk(1000, true));
    expect(r.best[0].corr).toBeGreaterThan(0.95);
    expect(r.best[0].strong).toBeGreaterThan(0.5);
    expect(r.best[0]).toMatchObject({ n: 999, independent: 999 });
    expect(r.best[1]).toMatchObject({ n: 995, independent: 199 });
    expect(Math.abs(r.top10[0].t!)).toBeLessThan(3);
    expect(r.band[0]).toEqual({ n: 0, independent: 0, corr: null, t: null, strong: null });
    expect(r.best[4].corr).toBeNull();                 // 940 seconds hold only 15 separate minutes
  });

  it("stays quiet on noise about as often as it should", () => {
    let loud = 0, cells = 0;
    for (let i = 0; i < 40; i++) for (const row of [study(walk(600, false))]) for (const c of [...row.best, ...row.top10, ...row.flow]) if (c.t != null) { cells++; loud += Number(Math.abs(c.t) > 2); }
    expect(cells).toBeGreaterThan(300);
    expect(loud / cells).toBeLessThan(0.09);
  });

  it("does not bridge missing seconds", () => {
    const s = walk(200, true).filter((x) => x.sec % 2 === 0);
    expect(study(s).best[0].n).toBe(0);
    expect(study(s).best[2].n).toBe(95);
  });
});
