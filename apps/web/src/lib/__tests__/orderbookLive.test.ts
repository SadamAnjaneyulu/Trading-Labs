import { describe, expect, it } from "vitest";
import { bookStream, depthUrl, LocalBook, parseChange, parseTrade, takeSample, tradeStream, type Snapshot } from "../orderbook";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Real Binance data, so only when asked for: BINANCE_LIVE=1. Spot only, as futures refuse US servers. */
describe.skipIf(!process.env.BINANCE_LIVE)("live order book", () => {
  it.each(["BTCUSDT", "SOLUSDT"])("%s: a book kept from changes equals a fresh one from Binance", async (symbol) => {
    const kept = new LocalBook("binance"), fresh = new LocalBook("binance");
    let changes = 0, trades = 0, missed = 0;
    const book = new WebSocket(bookStream("binance", symbol)), tape = new WebSocket(tradeStream("binance", symbol));
    const snapshot = async () => (await (await fetch(depthUrl("binance", symbol))).json()) as Snapshot;
    try {
      book.onmessage = (e) => {
        const c = parseChange(String(e.data), symbol);
        if (!c) return;
        changes++;
        const was = kept.synced;
        if (!kept.apply(c) && was) missed++;
        fresh.apply(c);
      };
      tape.onmessage = (e) => { if (parseTrade(String(e.data), symbol)) trades++; };
      await wait(3_000);
      expect(kept.load(await snapshot())).toBe(true);
      await wait(40_000);
      expect(kept.synced).toBe(true);
      const late = await snapshot();
      await wait(1_000);
      expect(fresh.load(late)).toBe(true);

      const low = Math.max(kept.low, fresh.low), high = Math.min(kept.high, fresh.high);
      const inside = (b: LocalBook, side: "bids" | "asks") => b.side(side).filter(([p]) => p >= low && p <= high);
      const levels = inside(fresh, "bids").length + inside(fresh, "asks").length;
      console.log(`${symbol}: ${changes} changes, ${trades} trades, ${missed} missed, ${levels} price levels compared`);
      expect(levels).toBeGreaterThan(100);
      expect(inside(kept, "bids")).toEqual(inside(fresh, "bids"));
      expect(inside(kept, "asks")).toEqual(inside(fresh, "asks"));
      expect(missed).toBe(0);
      expect(takeSample(kept, 1, 1)).not.toBeNull();
    } finally {
      book.close();
      tape.close();
    }
  }, 70_000);
});
