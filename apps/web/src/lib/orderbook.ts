/**
 * Coinbase level 2 order book, kept in the browser from Coinbase's public Advanced Trade feed: the feed sends the
 * whole book first, then every change. Every message on a connection is numbered, so a missed one is seen and the
 * book is rebuilt from a fresh subscription instead of being shown wrong. Also the once a second samples and the test
 * of what each signal said about the next move. Pure.
 */
import { COINBASE_FEED } from "./crypto";

export type Level = [price: number, qty: number];
type Row = { side: "bid" | "offer"; price_level: string; new_quantity: string };
export type BookEvent = { type: "snapshot" | "update"; updates: Row[] };
/** One message of a connection: its number and time, and what it carried for this pair. */
export type FeedMessage = { seq: number; at: number; book: BookEvent[]; trades: Trade[] };

export const FEED = COINBASE_FEED;
/** Subscribe messages for one connection. Heartbeats keep a quiet connection open. */
export const subscribe = (channel: "level2" | "market_trades", symbol: string) => [
  JSON.stringify({ type: "subscribe", channel, product_ids: [symbol] }),
  JSON.stringify({ type: "subscribe", channel: "heartbeats" }),
];

/** RFC 3339 with up to nine decimals, in milliseconds. */
const millis = (t: unknown) => (typeof t === "string" ? Date.parse(t.replace(/(\.\d{3})\d+/, "$1")) : NaN);

export type Trade = { at: number; qty: number; buy: boolean };

export function parseFeed(raw: string, symbol: string): FeedMessage | null {
  try {
    const m = JSON.parse(raw), seq = Number(m?.sequence_num), at = millis(m?.timestamp);
    if (!Number.isInteger(seq) || !Array.isArray(m.events)) return null;
    const out: FeedMessage = { seq, at, book: [], trades: [] };
    if (m.channel === "l2_data")
      for (const e of m.events)
        if (e?.product_id === symbol && (e.type === "snapshot" || e.type === "update") && Array.isArray(e.updates)) out.book.push({ type: e.type, updates: e.updates });
    if (m.channel === "market_trades")
      for (const e of m.events) {
        if (e?.type !== "update" || !Array.isArray(e.trades)) continue;      // the first message repeats past trades
        for (const t of e.trades) {
          const qty = Number(t?.size), when = millis(t?.time);
          // Coinbase gives the maker's side, so a SELL maker means a buyer crossed the spread.
          if (t?.product_id === symbol && qty > 0 && Number.isFinite(when)) out.trades.push({ at: when, qty, buy: t.side === "SELL" });
        }
      }
    return out;
  } catch {
    return null;
  }
}

/** Numbers each connection's messages must follow without a hole. */
export class Sequence {
  private last: number | null = null;
  reset() { this.last = null; }
  /** False when a message was missed or came out of order. */
  next(seq: number): boolean {
    const ok = this.last === null || seq === this.last + 1;
    this.last = seq;
    return ok;
  }
}

export class LocalBook {
  readonly bids = new Map<number, number>();
  readonly asks = new Map<number, number>();
  /** Prices between which every level is known. Coinbase sends the whole book, so all of them. */
  low = 0;
  high = Infinity;
  decimals = 2;
  synced = false;

  /** Forget the book, for a new connection. */
  reset() {
    this.bids.clear();
    this.asks.clear();
    this.synced = false;
  }

  /** Take one event. A snapshot replaces the book; changes before the first snapshot are ignored. */
  apply(e: BookEvent) {
    if (e.type === "snapshot") {
      this.bids.clear();
      this.asks.clear();
      this.decimals = Math.max(0, ...e.updates.map((u) => u.price_level.replace(/\.?0+$/, "").split(".")[1]?.length ?? 0));
      this.synced = true;
    } else if (!this.synced) return;
    for (const u of e.updates) {
      const side = u.side === "bid" ? this.bids : u.side === "offer" ? this.asks : null, p = Number(u.price_level), q = Number(u.new_quantity);
      if (!side || !Number.isFinite(p) || !Number.isFinite(q)) continue;
      if (q === 0) side.delete(p);
      else side.set(p, q);                                          // sizes are totals, not differences
    }
  }

/** Best first, inside the known range. */
  side(which: "bids" | "asks", within = Infinity): Level[] {
    const bid = which === "bids", rows = [...this[which]].filter(([p]) => p >= this.low && p <= this.high);
    rows.sort((a, b) => (bid ? b[0] - a[0] : a[0] - b[0]));
    if (!Number.isFinite(within) || !rows.length) return rows;
    const end = rows[0][0] + (bid ? -within : within);
    return rows.filter(([p]) => (bid ? p >= end : p <= end));
  }
}

/** A round price step, so that `rows` of them span `range`. */
export function priceStep(range: number, rows: number, tick: number): number {
  const raw = Math.max(range / rows, tick), unit = 10 ** Math.floor(Math.log10(raw) + 1e-9);
  return Number((unit * ([1, 2, 5, 10].find((m) => m * unit >= raw * 0.999) ?? 10)).toPrecision(2));
}

export const HEAT_ROWS = 60;         // price rows each side of the middle
export const CSV_LEVELS = 20;
export const KEEP = 3600;            // samples, one a second
const BAND = 0.0005;                 // 0.05% each side of the middle

/** The book at the end of one second, and what traded during it. */
export type Sample = {
  sec: number;
  bid: number;
  ask: number;
  mid: number;
  best: number;
  top10: number;
  band: number | null;
  buy: number;
  sell: number;
  /** Size per price row from `row0` upwards. NaN where the known book does not reach. */
  row0: number;
  heat: Float32Array;
  levels: [number, number, number, number][];
};

const lean = (b: number, a: number) => (b + a > 0 ? (b - a) / (b + a) : 0);
const total = (rows: Level[]) => rows.reduce((n, [, q]) => n + q, 0);

export function takeSample(book: LocalBook, sec: number, step: number): Sample | null {
  const bids = book.side("bids"), asks = book.side("asks");
  if (!bids.length || !asks.length || bids[0][0] >= asks[0][0]) return null;
  const bid = bids[0][0], ask = asks[0][0], mid = (bid + ask) / 2;
  const row0 = Math.floor(mid / step) - HEAT_ROWS;
  const heat = new Float32Array(2 * HEAT_ROWS + 1);
  for (let i = 0; i < heat.length; i++) if ((row0 + i) * step < book.low || (row0 + i + 1) * step > book.high) heat[i] = NaN;
  for (const [p, q] of [...bids, ...asks]) {
    const i = Math.floor(p / step + 1e-6) - row0;
    if (i >= 0 && i < heat.length) heat[i] += q;
  }
  const reach = mid * BAND;
  const n = Math.min(CSV_LEVELS, bids.length, asks.length);
  return {
    sec, bid, ask, mid, row0, heat, buy: 0, sell: 0,
    best: lean(bids[0][1], asks[0][1]),
    top10: lean(total(bids.slice(0, 10)), total(asks.slice(0, 10))),
    band: mid - reach < book.low || mid + reach > book.high ? null
      : lean(total(bids.filter(([p]) => p >= mid - reach)), total(asks.filter(([p]) => p <= mid + reach))),
    levels: Array.from({ length: n }, (_, i) => [...bids[i], ...asks[i]]),
  };
}

/** Rows the Live market page's replay reads: timestamp, bid, bid size, ask, ask size. */
export function toCsv(samples: Sample[]): string {
  return samples
    .filter((s) => s.levels.length === CSV_LEVELS)
    .flatMap((s) => s.levels.map((r) => `${new Date(s.sec * 1000).toISOString()},${r.join(",")}`))
    .join("\n");
}

// ---------------------------------------------------------------- does a signal say anything about the next move?
export const HORIZONS = [1, 5, 10, 30, 60];
const FLOW_SECONDS = 10;
export const SIGNALS = [
  { key: "best", label: "Best bid and ask size" },
  { key: "top10", label: "Top 10 levels" },
  { key: "band", label: "Size within 0.05%" },
  { key: "flow", label: `Trades, last ${FLOW_SECONDS} s` },
] as const;
export type SignalKey = (typeof SIGNALS)[number]["key"];
export type Cell = {
  /** Seconds that have both a signal and a later price. */
  n: number;
  /** Of those, how many do not share price moves with each other. */
  independent: number;
  /** Rank correlation of the signal with the move after it. */
  corr: number | null;
  t: number | null;
  /** Average move in basis points towards the signal's side, over the strongest fifth of signals. */
  strong: number | null;
};

export function ranks(v: number[]): number[] {
  const order = v.map((_, i) => i).sort((a, b) => v[a] - v[b]);
  const out = new Array<number>(v.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && v[order[j + 1]] === v[order[i]]) j++;
    for (let k = i; k <= j; k++) out[order[k]] = (i + j) / 2;
    i = j + 1;
  }
  return out;
}

function correlation(a: number[], b: number[]): number | null {
  const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null;
}

export function study(samples: Sample[]): Record<SignalKey, Cell[]> {
  const at = new Map(samples.map((s) => [s.sec, s]));
  const value = (s: Sample, key: SignalKey): number | null => {
    if (key !== "flow") return s[key];
    let buy = 0, sell = 0;
    for (let i = 0; i < FLOW_SECONDS; i++) {
      const x = at.get(s.sec - i);
      if (!x) return null;
      buy += x.buy;
      sell += x.sell;
    }
    return buy + sell > 0 ? lean(buy, sell) : null;
  };
  const cell = (key: SignalKey, h: number): Cell => {
    const x: number[] = [], y: number[] = [];
    for (const s of samples) {
      const later = at.get(s.sec + h), v = later && value(s, key);
      if (!later || v == null) continue;
      x.push(v);
      y.push((later.mid / s.mid - 1) * 1e4);
    }
    const independent = Math.floor(x.length / h);
    if (independent < 30) return { n: x.length, independent, corr: null, t: null, strong: null };
    const corr = correlation(ranks(x), ranks(y));
    const cut = x.map(Math.abs).sort((a, b) => b - a)[Math.floor(x.length / 5)];
    const picks = x.flatMap((v, i) => (v !== 0 && Math.abs(v) >= cut ? [Math.sign(v) * y[i]] : []));
    return {
      n: x.length, independent, corr,
      t: corr == null || Math.abs(corr) >= 1 ? null : corr * Math.sqrt((independent - 2) / (1 - corr * corr)),
      strong: picks.length ? picks.reduce((a, b) => a + b, 0) / picks.length : null,
    };
  };
  return Object.fromEntries(SIGNALS.map(({ key }) => [key, HORIZONS.map((h) => cell(key, h))])) as Record<SignalKey, Cell[]>;
}
