"use client";

import { useState } from "react";
import type { Holding, Order } from "@/lib/brokers/types";
import { amount, count, money, Signed } from "./format";

export type Row<T> = T & { broker: string };

/*
 * One set of markup for both widths. On a phone each row is a small block: the name and the money on the first
 * line, the rest under it. From the md breakpoint it is one line per row, lined up in columns.
 */
const LINE_COLUMNS = "md:grid-cols-[minmax(0,2.2fr)_repeat(3,minmax(0,1fr))_minmax(0,1.6fr)_minmax(0,1fr)]";
const HEAD = "hidden border-b border-line pb-2 text-[14px] font-medium text-mute md:grid md:gap-x-4";
const ROW = "grid grid-cols-3 items-baseline gap-x-3 gap-y-1 border-b border-line-soft py-3 last:border-b-0 md:gap-x-4 md:py-2.5";

/** A word shown before a figure on a phone, where there are no column heads. */
const Lead = ({ children }: { children: string }) => <span className="text-mute md:hidden">{children} </span>;

function Name({ symbol, extra }: { symbol: string; extra: string[] }) {
  return (
    <div role="rowheader" className="order-1 col-span-2 min-w-0 md:order-none md:col-span-1">
      <span className="break-all text-[15.5px] font-semibold">{symbol}</span>
      <span className="block text-[13px] text-mute">{extra.filter(Boolean).join("  ")}</span>
    </div>
  );
}

/** Loss to the left of the middle, gain to the right, all rows on one scale. */
function Bar({ value, scale }: { value: number | null; scale: number }) {
  const share = value === null || !scale ? 0 : Math.min(1, Math.abs(value) / scale) * 50;
  return (
    <div aria-hidden className="relative order-6 col-span-3 h-1.5 self-center rounded-full bg-raise md:order-none md:col-span-1 md:h-2.5">
      {share > 0 && <span className={`absolute inset-y-0 rounded-full ${value! > 0 ? "left-1/2 bg-gain" : "right-1/2 bg-loss"}`} style={{ width: `${share}%` }} />}
      <span className="absolute -inset-y-0.5 left-1/2 w-px bg-line-strong" />
    </div>
  );
}

export function Lines({ label, rows, direction }: { label: string; rows: Row<Holding>[]; direction: boolean }) {
  const scale = Math.max(0, ...rows.map((r) => Math.abs(r.pnl ?? 0)));
  return (
    <div role="table" aria-label={label}>
      <div role="row" className={`${HEAD} ${LINE_COLUMNS}`}>
        {["Instrument", "Quantity", "Average", "Last price"].map((h, i) => <span key={h} role="columnheader" className={i ? "text-right" : ""}>{h}</span>)}
        <span role="columnheader" className="text-center">Loss and gain</span>
        <span role="columnheader" className="text-right">P&amp;L</span>
      </div>
      {rows.map((r, i) => {
        const closed = direction && r.quantity === 0;
        return (
          <div role="row" key={`${r.broker}-${r.symbol}-${r.product}-${i}`} className={`${ROW} ${LINE_COLUMNS}`}>
            <Name symbol={r.symbol} extra={[r.exchange, r.product, r.broker]} />
            <div role="cell" className="figure order-3 text-[14.5px] md:order-none md:text-right">
              {direction && <span className={`mr-1.5 ${closed ? "text-mute" : "text-dim"}`}>{closed ? "Closed" : r.quantity > 0 ? "Long" : "Short"}</span>}
              {closed ? null : <>{!direction && <Lead>Qty</Lead>}{count.format(Math.abs(r.quantity))}</>}
            </div>
            <div role="cell" className="figure order-4 text-center text-[14.5px] md:order-none md:text-right"><Lead>Avg</Lead>{amount(r.average)}</div>
            <div role="cell" className="figure order-5 text-right text-[14.5px] md:order-none"><Lead>Last</Lead>{amount(r.last)}</div>
            <Bar value={r.pnl} scale={scale} />
            <div role="cell" className="order-2 text-right text-[16px] font-semibold md:order-none"><Signed value={r.pnl} className="px-1" /></div>
          </div>
        );
      })}
    </div>
  );
}

export const rejected = (o: Order) => /reject|cancel|fail|expire|lapse/i.test(o.status);
export const filled = (o: Order) => !rejected(o) && o.quantity > 0 && o.filled >= o.quantity;
export const waiting = (o: Order) => !rejected(o) && !filled(o);

export const ORDER_VIEWS = { all: () => true, waiting, filled, rejected } as const;
export type OrderView = keyof typeof ORDER_VIEWS;
const VIEW_NAMES: Record<OrderView, string> = { all: "All", waiting: "Waiting", filled: "Filled", rejected: "Not filled" };

/** "2026-12-24 09:31:05" as "09:31:05" when it is today in India, with the day and month otherwise. */
function orderTime(at: string) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d:\d\d)$/.exec(at);
  if (!m) return at || "–";
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  return `${m[1]}-${m[2]}-${m[3]}` === today ? m[4] : `${m[3]}/${m[2]} ${m[4]}`;
}

const ORDER_COLUMNS = "md:grid-cols-[minmax(0,.9fr)_minmax(0,.6fr)_minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)]";

export function Orders({ rows, view, onView }: { rows: Row<Order>[]; view: OrderView; onView: (view: OrderView) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = rows.filter(ORDER_VIEWS[view]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show orders">
        {(Object.keys(ORDER_VIEWS) as OrderView[]).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)}
            className={`h-8 cursor-pointer rounded-full border px-3 text-[14px] font-medium ${view === v ? "border-accent bg-accent-soft text-text" : "border-line text-dim hover:bg-raise"}`}>
            {VIEW_NAMES[v]} <span className="figure text-mute">{rows.filter(ORDER_VIEWS[v]).length}</span>
          </button>
        ))}
      </div>
      {!shown.length ? <p className="hint">No orders here.</p> : (
        <div role="table" aria-label="Today's orders">
          <div role="row" className={`${HEAD} ${ORDER_COLUMNS}`}>
            {["Time", "Side", "Instrument", "Filled", "Order price", "Filled at", "Status"].map((h) => (
              <span key={h} role="columnheader" className={["Filled", "Order price", "Filled at"].includes(h) ? "text-right" : ""}>{h}</span>
            ))}
          </div>
          {shown.map((o, i) => {
            const id = `${o.broker}-${o.id}-${i}`;
            const share = o.quantity ? Math.min(100, (o.filled / o.quantity) * 100) : 0;
            return (
              <div role="row" key={id} className={`${ROW} ${ORDER_COLUMNS}`}>
                <div role="cell" className="figure order-6 col-span-3 text-[13.5px] text-mute md:order-none md:col-span-1 md:text-[14.5px] md:text-dim">{orderTime(o.at)}</div>
                <div role="cell" className="order-3 md:order-none">
                  <span className={`inline-block rounded-[4px] px-2 py-0.5 text-[13px] font-semibold ${o.side === "Buy" ? "bg-gain-soft text-bid" : o.side === "Sell" ? "bg-loss-soft text-ask" : "bg-raise text-dim"}`}>{o.side || "–"}</span>
                </div>
                <div role="rowheader" className="order-1 col-span-2 min-w-0 md:order-none md:col-span-1">
                  <span className="break-all text-[15.5px] font-semibold">{o.symbol}</span>
                  <span className="block text-[13px] text-mute">{[o.exchange, o.product, o.type, o.broker].filter(Boolean).join("  ")}</span>
                </div>
                <div role="cell" className="figure order-4 text-[14.5px] md:order-none md:text-right">
                  <Lead>Filled</Lead>{count.format(o.filled)} / {count.format(o.quantity)}
                  <span aria-hidden className="mt-1 block h-1 rounded-full bg-raise"><span className="block h-full rounded-full bg-mute" style={{ width: `${share}%` }} /></span>
                </div>
                <div role="cell" className="figure order-5 text-center text-[14.5px] md:order-none md:text-right"><Lead>Asked</Lead>{o.price === null ? "Market" : money.format(o.price)}</div>
                <div role="cell" className="figure order-5 hidden text-right text-[14.5px] md:order-none md:block">{amount(o.average)}</div>
                <div role="cell" className={`order-2 text-right text-[14.5px] md:order-none md:text-left ${/reject|fail/i.test(o.status) ? "text-loss" : ""}`}>
                  {o.status || "–"}
                  {o.average !== null && <span className="figure block text-[13.5px] text-dim md:hidden">filled at {money.format(o.average)}</span>}
                  {o.note && (
                    <button type="button" className="ml-2 cursor-pointer text-[13px] text-mute underline" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>Why</button>
                  )}
                </div>
                {o.note && open === id && <p role="cell" className="hint order-7 col-span-3 md:order-none md:col-span-7">{o.note}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
