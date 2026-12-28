"use client";

import Link from "next/link";
import { useState } from "react";
import { MOST_ALERTS, type Alert } from "@/lib/live/alerts";
import { summarize } from "@/lib/live/chainSummary";
import { pct01 } from "@/lib/format";
import { useSharedFeed } from "./feeds";
import { NewsPanel } from "./NewsPanel";
import { price, type Level } from "./PriceChart";

export const SIDE_TABS = ["Today", "Levels", "Depth", "Options", "Alerts", "News"] as const;
export type SideTab = (typeof SIDE_TABS)[number];
export type Optionable = { venue: "india" | "crypto"; symbol: string };

const whole = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

/** Totals from the expiry the page is reading, taken from the feed it already has open. */
function OptionsGlance({ venue, symbol, newest, paused }: Optionable & { newest: number; paused: boolean }) {
  const feed = useSharedFeed(`${venue}:${symbol}`);
  const slice = feed?.chain?.slices.find((s) => s.expiry === feed.expiry) ?? feed?.chain?.slices[0];
  const found = slice ? summarize(slice) : null;
  const at = `?at=${encodeURIComponent(`${venue}:${symbol}`)}`;
  const rows: [string, string][] = !found ? [] : [
    ["Expiry", slice!.expiry.slice(0, 10)],
    ...(found.atm && newest > 0 ? [["Move priced to expiry", `±${price(found.atm.straddle)} (${pct01(found.atm.straddle / newest, 2)})`], ["At the money strike", whole(found.atm.strike)]] as [string, string][] : []),
    ...(found.calls > 0 ? [["Puts per call, open", (found.puts / found.calls).toFixed(2)]] as [string, string][] : []),
    ["Most calls open at", found.callStrikes.map((s) => whole(s.strike)).join(", ") || "none read"],
    ["Most puts open at", found.putStrikes.map((s) => whole(s.strike)).join(", ") || "none read"],
  ];
  return (
    <div className="space-y-2 px-3.5 py-3">
      {rows.length ? <dl className="num divide-y divide-line-soft">{rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</dl>
        : <p className="hint">{feed?.error || (paused ? "Paused." : feed?.status || "Waiting for quotes.")}</p>}
      {feed?.login && <Link className="btn-primary btn-sm" href="/app/brokers">Open Brokers</Link>}
      {found && <p className="hint">Counted from the quotes received so far, with no model. Open contracts show where positions sit, not which way price will go.</p>}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-label">
        <Link className="text-accent underline" href={`/app/markets/chain${at}`}>Full chain</Link>
        <Link className="text-accent underline" href={`/app/markets/positioning${at}`}>Positioning</Link>
      </p>
    </div>
  );
}

function Row({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return <div className="flex items-baseline justify-between gap-3 py-2"><dt className="font-sans text-label text-mute">{k}</dt><dd className={`text-right ${tone ?? ""}`}>{v}</dd></div>;
}

function Alerts({ alerts, newest, add, remove, live }: { alerts: Alert[]; newest: number; add: (price: number) => void; remove: (id: string) => void; live: boolean }) {
  const [text, setText] = useState("");
  const value = Number(text.replace(/,/g, ""));
  const ok = Number.isFinite(value) && value > 0 && alerts.length < MOST_ALERTS;
  return (
    <div className="space-y-3 px-3.5 py-3">
      {!live && <p className="hint">This series is stored data, so there is no price to watch.</p>}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (ok && live) { add(value); setText(""); } }}>
        <input className="input num min-w-0 flex-1" inputMode="decimal" aria-label="Alert price" placeholder={newest ? price(newest) : "Price"} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn-primary btn-sm" disabled={!ok || !live}>Set alert</button>
      </form>
      {alerts.length > 0 && <ul className="num divide-y divide-line-soft">{[...alerts].sort((a, b) => b.price - a.price).map((a) => (
        <li key={a.id} className="flex items-center gap-2 py-1.5">
          <span className="min-w-0 flex-1">{price(a.price)} <span className="font-sans text-caption text-mute">{a.hit ? "reached" : newest ? `${pct01(a.price / newest - 1, 2)} away` : "waiting"}</span></span>
          <button type="button" className="cursor-pointer text-caption text-loss" aria-label={`Delete the alert at ${price(a.price)}`} onClick={() => remove(a.id)}>Delete</button>
        </li>
      ))}</ul>}
      <p className="hint">Alerts are kept on this device and checked only while this chart is open. They show on the page; nothing is sent to your phone or email.</p>
    </div>
  );
}

/** What sits beside the chart: today in figures, the levels drawn and what they rest on, the book, options, alerts and news. */
export function SidePanel({ tab, pick, close, rows, levels, basis, newest, depth, options, alerts, add, remove, live, paused, replaying }: {
  tab: SideTab; pick: (tab: SideTab) => void; close: () => void; rows: [string, string][]; levels: Level[]; basis: string[]; newest: number;
  depth: React.ReactNode; options: Optionable | null; alerts: Alert[]; add: (price: number) => void; remove: (id: string) => void; live: boolean; paused: boolean;
  /** While replaying, what is live stays out of sight. */ replaying: boolean;
}) {
  return (
    <aside aria-label="Beside the chart" className="h-fit min-w-0 rounded-[var(--r-pane)] border border-line bg-panel">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        <div role="tablist" aria-label="Beside the chart" className="flex min-w-0 flex-1 flex-wrap">
          {SIDE_TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => pick(t)}
            className={`h-8 cursor-pointer rounded-[var(--r-ctl)] px-1.5 text-caption ${tab === t ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{t}</button>)}
        </div>
        <button type="button" className="btn-ghost btn-sm !px-1.5" aria-label="Close the side panel" onClick={close}>×</button>
      </div>
      <div role="tabpanel" aria-label={tab} className="text-body">
        {tab === "Today" && <dl className="num divide-y divide-line-soft px-3.5">{rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</dl>}
        {tab === "Levels" && <div className="space-y-2 px-3.5 py-3">
          {levels.length ? <dl className="num divide-y divide-line-soft">{[...levels].sort((a, b) => b.price - a.price).map((l) =>
            <Row key={l.label} k={l.label} v={`${price(l.price)}${newest ? ` (${pct01(l.price / newest - 1, 2)})` : ""}`} />)}</dl>
            : <p className="hint">No levels are on the chart. Turn one on above it.</p>}
          {basis.map((line) => <p key={line} className="hint">{line}</p>)}
        </div>}
        {tab === "Depth" && depth}
        {tab === "News" && !replaying && <NewsPanel paused={paused} />}
        {replaying && (tab === "Options" || tab === "Alerts" || tab === "News") ? <p className="hint px-3.5 py-3">Hidden while replaying.</p>
          : tab === "Options" ? (options ? <OptionsGlance {...options} newest={newest} paused={paused} />
            : <p className="hint px-3.5 py-3">Options are read for the Indian indices and for BTC, ETH, SOL and XRP.</p>)
          : tab === "Alerts" && <Alerts alerts={alerts} newest={newest} add={add} remove={remove} live={live} />}
      </div>
    </aside>
  );
}
