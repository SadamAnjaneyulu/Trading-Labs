import { expect, it } from "vitest";
import { initial, transition, type BookState, type Command } from "../paper";
const now = Date.parse("2026-01-02T08:00:00Z");
const cfg = { currency: "INR", point: 10, tick: .25, slip: 1, max: 2, fee: 1, loss: 100 } as const;
const order = (side: "buy" | "sell" | "close", units=1): Command => ({kind:"order",order:{side,units}});
const tick = (s:BookState, bid: number, delta=1000, ask=bid+.25) => transition(s, cfg,
  {kind:"tick",quote:{bid,ask,at:new Date(now+delta).toISOString()}}, now+delta);

it("uses the next quote, spread, slippage and one round trip fee", () => {
  const queued = transition(initial,cfg,order("buy",2),now).state;
  const same = tick(queued,100,0).state;
  expect(same.qty).toBe(0);
  const filled = tick(same,100).state;
  expect(filled.entry).toBe(100.5);
  expect(filled.marked).toBe(-17);
  const close = transition(filled,cfg,order("close"), now+1100).state;
  const result = tick(close,102,2000);
  expect(result.state.realized).toBe(23);
  expect(result.state.qty).toBe(0);
  expect(result.event?.pnl).toBe(23);
});

it("shorts stop on a gap and remain blocked until a new session", () => {
  const short = tick(transition(initial,cfg,order("sell"),now).state,100).state;
  const stopped = tick(short,115,2000).state;
  expect(stopped.halted).toBe(true);
  expect(stopped.realized).toBeLessThan(-100);
  expect(() => transition(stopped,cfg,order("buy"))).toThrow();
  expect(tick(stopped,115,86400000).state.halted).toBe(false);
});

it("rejects stale and crossed quotes, oversizing and duplicate updates", () => {
  const s=tick(initial,100).state;
  expect(()=>tick(s,100)).toThrow();
  expect(()=>tick(s,101,2000,100)).toThrow();
  expect(()=>tick(s,101.12,2000)).toThrow();
  expect(()=>transition(initial,cfg,order("buy",3))).toThrow();
  expect(()=>transition(initial,cfg,{kind:"tick",quote:s.quote!},now+50000)).toThrow();
});

it("expires, cancels and rejects duplicate signals", () => {
  const queued = transition(initial,cfg,order("buy"),now).state;
  expect(()=>transition(queued,cfg,order("buy"),now)).toThrow();
  expect(tick(queued,100,62000).event?.action).toBe("Expired");
  expect(transition(queued,cfg,{kind:"cancel"}).state.pending).toBeNull();
});

it("charges only changes from the prior mark to the new session risk budget", () => {
  const long = tick(transition(initial,cfg,order("buy"),now).state,100).state;
  const previous = tick(long,110,2000).state;
  expect(previous.marked).toBe(91.5);
  const next = tick(previous,99,86400000).state;
  expect(next.halted).toBe(true);
  expect(next.dayNet).toBe(-110);
  expect(next.realized).toBe(-18.5);
});
