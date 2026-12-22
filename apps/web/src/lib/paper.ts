import { z } from "zod";

export const providers = ["Manual", "Groww", "Zerodha", "ICICI Direct", "ProjectX"] as const;
export const provider = z.enum(providers);
export const symbol = z.string().trim().min(1).max(150).regex(/^[A-Za-z0-9|:_./ &+-]+$/);
const price = z.number().positive().max(1e9);
const size = z.number().int().positive().max(10000);
export const settings = z.object({
  currency: z.enum(["INR", "USD"]), point: price, tick: price, max: size,
  fee: z.number().nonnegative().max(1e7), slip: z.number().int().min(0).max(100), loss: price,
}).strict();
export const quote = z.object({ at: z.iso.datetime({ offset: true }), bid: price, ask: price }).strict();
export const order = z.object({ side: z.enum(["buy", "sell", "close"]), units: size }).strict();
export const command = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("order"), order }).strict(),
  z.object({ kind: z.literal("cancel") }).strict(),
  z.object({ kind: z.literal("tick"), quote }).strict(),
]);
export type Settings = z.infer<typeof settings>;
export type Command = z.infer<typeof command>;
export type Quote = z.infer<typeof quote>;
type Order = z.infer<typeof order> & { after: number };
export type BookState = {
  qty: number; entry: number; realized: number; dayNet: number; day: string;
  marked: number; carry: number; halted: boolean; pending: Order | null; quote: Quote | null;
};
export type BookEvent = { action: string; at: string; price?: number; pnl?: number; qty?: number; day?: string; quote?: Quote };
export type Book = { id: string; strategyId: string; provider: string; symbol: string; version: number;
  settings: Settings; state: BookState; events: BookEvent[] };
export const initial: BookState = { qty: 0, entry: 0, realized: 0, marked: 0, carry: 0, dayNet: 0, day: "", halted: false, pending: null, quote: null };

export class PaperError extends Error {}
function session(at: number, currency: Settings["currency"]) {
  const us = currency === "USD";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: us ? "America/Chicago" : "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day") + (us && get("hour") >= 17 ? 1 : 0))).toISOString().slice(0, 10);
}

// One position per book. A submitted signal can only fill on a subsequent quote.
export function transition(previous: BookState, cfg: Settings, cmd: Command, now = Date.now()) {
  const s = { ...previous };
  let event: BookEvent | null = null;
  const at = new Date(now).toISOString();
  if (cmd.kind === "cancel") {
    if (!s.pending) throw new PaperError("No pending order.");
    s.pending = null;
    event = { action: "Cancelled", at };
  } else if (cmd.kind === "order") {
    const { side, units } = cmd.order;
    if (s.pending) throw new PaperError("Cancel the existing order first.");
    if (side === "close" ? !s.qty : !!s.qty) throw new PaperError("Close the existing position before opening another. Only open positions can be closed.");
    if (side !== "close" && (s.halted || units > cfg.max)) throw new PaperError("Daily stop active or requested size exceeds the book limit.");
    s.pending = { side, units: side === "close" ? Math.abs(s.qty) : units, after: now };
    event = { action: "Queued " + side, qty: s.pending.units, at };
  } else {
    const q = cmd.quote;
    const ms = Date.parse(q.at);
    if (!Number.isFinite(ms) || ms > now + 2000 || now - ms > 30000) throw new PaperError("Quote must be within 30 seconds of the server clock.");
    if (s.quote && ms <= Date.parse(s.quote.at)) throw new PaperError("Duplicate or older quote.");
    const slip = cfg.tick * cfg.slip;
    if (q.bid > q.ask || q.bid <= slip) throw new PaperError("Invalid spread or price after slippage.");
    if ([q.bid, q.ask].some(p => Math.abs(p / cfg.tick - Math.round(p / cfg.tick)) > 1e-6))
      throw new PaperError("Price is off the configured tick grid.");
    s.quote = q;
    const day = session(ms, cfg.currency);
    if (day !== s.day) {
      s.day = day;
      // Prior session's close-to-liquidate mark has already accrued to the previous day.
      s.carry = s.marked;
      s.dayNet = 0;
      s.halted = false;
    }
    const pending = s.pending;
    let closing = false;
    if (pending && ms > pending.after) {
      s.pending = null;
      if (now - pending.after > 60000 || ms - pending.after > 60000) {
        event = { action: "Expired", at: q.at, quote: q };
      } else if (pending.side === "close") closing = true;
      else if ((q.ask - q.bid + 2 * slip) * cfg.point * pending.units + cfg.fee * pending.units >= cfg.loss + s.dayNet) {
        event = { action: "Spread and costs exceed loss budget", at: q.at, quote: q };
      } else {
        s.qty = pending.units * (pending.side === "buy" ? 1 : -1);
        s.entry = s.qty > 0 ? q.ask + slip : q.bid - slip;
        event = { action: "Filled " + pending.side, at: q.at, price: s.entry, qty: s.qty, quote: q };
      }
    }
    if (s.qty) {
      const exit = s.qty > 0 ? q.bid - slip : q.ask + slip;
      s.marked = (exit - s.entry) * cfg.point * s.qty - cfg.fee * Math.abs(s.qty);
      s.halted = s.dayNet + s.marked - s.carry <= -cfg.loss;
      if (closing || s.halted) {
        event = { action: s.halted ? "Daily stop" : "Closed", at: q.at, price: exit, qty: s.qty, pnl: s.marked, day, quote: q };
        s.realized += s.marked;
        s.dayNet += s.marked - s.carry;
        s.carry = 0;
        s.marked = s.qty = s.entry = 0;
        s.pending = null;
      }
    }
  }
  return { state: s, event };
}
