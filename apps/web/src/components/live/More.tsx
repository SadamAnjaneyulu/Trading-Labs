"use client";

import { useState } from "react";
import { BINANCE_ASSETS } from "@/lib/live/binanceOptions";
import { indices } from "@/lib/live/session";

/** Folded away until asked for, and only then loaded. */
export function More({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-[var(--r-pane)] border border-line" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer px-4 py-3 text-body font-medium text-dim">More: {label}</summary>
      {open && <div className="space-y-6 px-4 pb-4">{children}</div>}
    </details>
  );
}

/** Whether this stored series also has a live options reading on its tab. Stocks and US markets do not. */
export const hasLive = (market: string, symbol: string) => market.startsWith("binance")
  ? BINANCE_ASSETS.some((a) => symbol === `${a}USDT`)
  : (market === "nse" || market === "bse") && indices.some(([, , s]) => s === symbol);
