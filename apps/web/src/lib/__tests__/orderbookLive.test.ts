import { describe, expect, it } from "vitest";
import { FEED, LocalBook, parseFeed, Sequence, subscribe, takeSample } from "../orderbook";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Real Coinbase data, so only when asked for: COINBASE_LIVE=1. */
describe.skipIf(!process.env.COINBASE_LIVE)("live order book", () => {
  it.each(["BTC-USD", "SOL-USD"])("%s: a book kept from changes equals a fresh snapshot", async (symbol) => {
    const kept = new LocalBook(), fresh = new LocalBook(), order = new Sequence();
    let changes = 0, missed = 0;
    const open = (onMessage: (raw: string) => void) => {
      const ws = new WebSocket(FEED);
      ws.onopen = () => { for (const m of subscribe("level2", symbol)) ws.send(m); };
      ws.onmessage = (e) => onMessage(String(e.data));
      return ws;
    };
    const book = open((raw) => {
      const m = parseFeed(raw, symbol);
      if (!m) return;
      if (!order.next(m.seq)) missed++;
      for (const e of m.book) { changes++; kept.apply(e); }
    });
    let second: WebSocket | undefined;
    try {
      await wait(40_000);
      expect(kept.synced).toBe(true);
      // A second subscription's snapshot is the book as Coinbase holds it now.
      book.close();
      second = open((raw) => { for (const e of parseFeed(raw, symbol)?.book ?? []) if (e.type === "snapshot") fresh.apply(e); });
      await wait(5_000);
      expect(fresh.synced).toBe(true);
      const near = (b: LocalBook, side: "bids" | "asks") => b.side(side).slice(0, 50);
      console.log(`${symbol}: ${changes} events, ${missed} missed, ${kept.bids.size + kept.asks.size} levels kept`);
      expect(missed).toBe(0);
      // The book moves in the moment between closing one subscription and opening the other, so the best
      // levels are compared loosely: most of the 50 nearest prices on each side must agree in size.
      for (const side of ["bids", "asks"] as const) {
        const a = new Map(near(kept, side)), b = near(fresh, side);
        expect(b.filter(([p, q]) => a.get(p) === q).length).toBeGreaterThan(30);
      }
      expect(takeSample(kept, 1, 1)).not.toBeNull();
    } finally {
      book.close();
      second?.close();
    }
  }, 70_000);
});
