import { describe, expect, it } from "vitest";
import { parseRecording } from "../market";
import { HEAT_ROWS, LocalBook, parseFeed, priceStep, ranks, Sequence, study, subscribe, takeSample, toCsv, type BookEvent, type Sample } from "../orderbook";

const row = (side: "bid" | "offer", price: string, qty: string) => ({ side, price_level: price, new_quantity: qty });
const snapshot = (): BookEvent => ({ type: "snapshot", updates: [row("bid", "100.50", "1"), row("bid", "100.00", "2"), row("offer", "101.00", "3"), row("offer", "102.00", "4")] });

describe("order book", () => {
  it("subscribes to the public feed with heartbeats and no key", () => {
    expect(subscribe("level2", "BTC-USD").map((m) => JSON.parse(m))).toEqual([
      { type: "subscribe", channel: "level2", product_ids: ["BTC-USD"] }, { type: "subscribe", channel: "heartbeats" },
    ]);
  });

  it("starts from the snapshot, follows changes, and ignores changes before it", () => {
    const b = new LocalBook();
    b.apply({ type: "update", updates: [row("bid", "100.50", "99")] });       // before any snapshot
    expect(b.synced).toBe(false);
    b.apply(snapshot());
    expect(b.side("bids")).toEqual([[100.5, 1], [100, 2]]);
    b.apply({ type: "update", updates: [row("bid", "100.50", "0"), row("bid", "100.40", "7"), row("offer", "101.00", "5")] });
    expect(b.side("bids")).toEqual([[100.4, 7], [100, 2]]);
    expect(b.side("asks")).toEqual([[101, 5], [102, 4]]);
    expect(b.decimals).toBe(1);
    expect([b.low, b.high]).toEqual([0, Infinity]);
    b.apply(snapshot());                                                         // a new subscription starts over
    expect(b.side("bids")).toEqual([[100.5, 1], [100, 2]]);
  });

  it("sees a missed message by its number", () => {
    const n = new Sequence();
    expect([1, 2, 3].map((x) => n.next(x))).toEqual([true, true, true]);
    expect(n.next(5)).toBe(false);
    n.reset();
    expect(n.next(9)).toBe(true);
  });

  it("reads only this pair, keeps past trades out, and names the side that crossed", () => {
    const book = { channel: "l2_data", timestamp: "2026-12-26T10:00:01.123456789Z", sequence_num: 7, events: [
      { type: "update", product_id: "BTC-USD", updates: [row("bid", "1", "2")] }, { type: "update", product_id: "ETH-USD", updates: [row("bid", "1", "2")] }] };
    const m = parseFeed(JSON.stringify(book), "BTC-USD")!;
    expect(m).toMatchObject({ seq: 7, at: Date.parse("2026-12-26T10:00:01.123Z"), trades: [] });
    expect(m.book).toHaveLength(1);
    const trade = (side: string, size = "2") => ({ trade_id: "1", product_id: "BTC-USD", price: "100", size, side, time: "2026-12-26T10:00:02.5Z" });
    const tape = { channel: "market_trades", timestamp: "2026-12-26T10:00:02Z", sequence_num: 8, events: [
      { type: "snapshot", trades: [trade("BUY")] }, { type: "update", trades: [trade("SELL"), trade("BUY"), trade("BUY", "x")] }] };
    // Coinbase gives the maker's side: a SELL maker means a buyer took the offer.
    expect(parseFeed(JSON.stringify(tape), "BTC-USD")!.trades).toEqual([
      { at: Date.parse("2026-12-26T10:00:02.5Z"), qty: 2, buy: true }, { at: Date.parse("2026-12-26T10:00:02.5Z"), qty: 2, buy: false }]);
    const beat = { channel: "heartbeats", timestamp: "2026-12-26T10:00:03Z", sequence_num: 9, events: [{ current_time: "x", heartbeat_counter: 3 }] };
    expect(parseFeed(JSON.stringify(beat), "BTC-USD")).toMatchObject({ seq: 9, book: [], trades: [] });
    expect(parseFeed("nope", "BTC-USD")).toBeNull();
  });

  it("picks round price steps no finer than the tick", () => {
    expect([priceStep(100, 50, 0.1), priceStep(0.0009, 50, 0.00001), priceStep(1, 50, 0.1), priceStep(260, 50, 0.01)]).toEqual([2, 0.00002, 0.1, 10]);
  });

  it("writes a recording the replay page accepts", () => {
    const b = new LocalBook();
    b.apply({ type: "snapshot", updates: [...Array.from({ length: 25 }, (_, i) => row("bid", String(100 - i), "1")), ...Array.from({ length: 25 }, (_, i) => row("offer", String(101 + i), "2"))] });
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
