"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { TapeItem } from "@/lib/live/tape";

const price = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: v < 100 ? 2 : 1, maximumFractionDigits: v < 100 ? 2 : 1 });

/** Prices across the desk's markets, read again every 30 seconds while the page is open. */
export function DeskTape() {
  const [items, setItems] = useState<TapeItem[] | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => fetch("/api/live/tape").then((r) => r.json()).then((j) => { if (live && Array.isArray(j.items)) setItems(j.items); }).catch(() => {});
    read();
    const t = setInterval(() => { if (document.visibilityState === "visible") read(); }, 30_000);
    return () => { live = false; clearInterval(t); };
  }, []);
  return <Tape items={items} />;
}

export function Tape({ items }: { items: TapeItem[] | null }) {
  const shown = items ?? ["NIFTY", "BANKNIFTY", "SENSEX", "NDX", "SPX", "GOLD", "BTC"].map((name) => ({ name, price: null, change: null, at: null, late: "reading", href: "/app/markets" }));
  return (
    <div className="flex overflow-x-auto rounded-[var(--r-pane)] border border-line bg-panel" aria-label="Prices">
      {shown.map((i) => (
        <Link key={i.name} href={i.href} className="min-w-[9.5rem] flex-1 border-r border-line px-3.5 py-2 last:border-r-0 hover:bg-raise">
          <span className="flex items-baseline justify-between gap-2 text-caption text-dim">
            <span className="font-medium">{i.name}</span>
            {i.change != null && <span className={`num ${i.change > 0 ? "text-gain" : i.change < 0 ? "text-loss" : ""}`}>{i.change > 0 ? "+" : ""}{i.change.toFixed(2)}%</span>}
          </span>
          <span className={`num block text-title font-medium ${i.price == null ? "text-mute" : ""}`}>{i.price == null ? "n/a" : price(i.price)}</span>
          <span className="num block text-caption text-mute">{i.late}</span>
        </Link>
      ))}
    </div>
  );
}
