"use client";

import { useEffect, useRef, useState } from "react";
import type { Layout, LayoutData } from "@/lib/live/layouts";

export type Indicator = "volume" | "vwap" | "bands" | "profile" | "previous" | "ema" | "sma" | "bollinger" | "supertrend" | "rsi" | "macd" | "stoch" | "adx" | "atr";
export type Indicators = Record<Indicator, boolean>;
export const INDICATORS: readonly (readonly [Indicator, string])[] = [
  ["volume", "Volume"], ["vwap", "VWAP"], ["bands", "VWAP bands (1 and 2 deviations)"], ["profile", "Volume profile, this session"],
  ["previous", "Previous session’s levels"], ["ema", "Moving averages (EMA 9 and 21)"],
  ["sma", "Moving averages (SMA 20 and 50)"], ["bollinger", "Bollinger bands (20, 2)"], ["supertrend", "Supertrend (10, 3)"],
  ["rsi", "RSI (14), own pane"], ["macd", "MACD (12, 26, 9), own pane"], ["stoch", "Stochastic (14, 3, 3), own pane"],
  ["adx", "ADX and DI (14), own pane"], ["atr", "ATR (14), own pane"],
];
const FIRST: Indicators = { volume: true, vwap: true, bands: false, profile: true, previous: false, ema: false, sma: false, bollinger: false, supertrend: false, rsi: false, macd: false, stoch: false, adx: false, atr: false };
const KEY = "tl-indicators";

/** Which indicators are on, kept in this browser. */
export function useIndicators() {
  const [on, set] = useState(FIRST);
  const keep = (next: Indicators) => {
    set(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* nothing to remember it in */ }
  };
  const merged = (saved: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(FIRST).map(([k, v]) => [k, typeof saved[k] === "boolean" ? saved[k] : v])) as Indicators;
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (saved) set(merged(saved));
    } catch { /* storage is blocked: keep the first choice */ }
  }, []);
  return [on, (name: Indicator) => keep({ ...on, [name]: !on[name] }), (saved: Record<string, boolean>) => keep(merged(saved))] as const;
}

function Menu({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div ref={root} className="relative">
      <button type="button" aria-expanded={open} className="btn btn-sm" onClick={() => setOpen(!open)}>{label} ▾</button>
      {open && <div className="absolute left-0 z-30 mt-1 max-h-[420px] w-[280px] max-w-[80vw] overflow-y-auto rounded-[var(--r-pane)] border border-line-strong bg-panel p-2 shadow-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function IndicatorMenu({ on, flip }: { on: Indicators; flip: (name: Indicator) => void }) {
  return (
    <Menu label="Indicators">
      {() => INDICATORS.map(([name, label]) => (
        <label key={name} className="flex cursor-pointer items-center gap-2.5 rounded-[var(--r-ctl)] px-2 py-2 text-label hover:bg-raise">
          <input type="checkbox" checked={on[name]} onChange={() => flip(name)} />{label}
        </label>
      ))}
    </Menu>
  );
}

/** Saved layouts, kept with the account so they open on any device. */
export function LayoutMenu({ current, apply }: { current: () => LayoutData; apply: (data: LayoutData) => void }) {
  const [list, setList] = useState<Layout[] | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  async function call(url: string, init?: RequestInit) {
    const response = await fetch(url, init);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Layouts could not be reached. Try again.");
    return body;
  }
  const load = () => call("/api/chart-layouts").then((b) => setList(b.layouts)).catch((e) => setNote(e.message));
  async function save(as: string) {
    setNote("Saving…");
    try {
      await call("/api/chart-layouts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: as, data: current() }) });
      setNote(`Saved “${as}”.`);
      setName("");
      await load();
    } catch (e) { setNote((e as Error).message); }
  }
  async function drop(which: string) {
    try {
      await call("/api/chart-layouts?" + new URLSearchParams({ name: which }), { method: "DELETE" });
      setNote(`Deleted “${which}”.`);
      await load();
    } catch (e) { setNote((e as Error).message); }
  }
  return (
    <span onClickCapture={() => { if (!list) void load(); }}>
      <Menu label="Layouts">
        {(close) => <div className="space-y-2">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save(name.trim()); }}>
            <input className="input min-w-0 flex-1" aria-label="Layout name" placeholder="Name this layout" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn-primary btn-sm" disabled={!name.trim()}>Save</button>
          </form>
          <ul className="max-h-[260px] overflow-y-auto">
            {list?.map((l) => <li key={l.name} className="flex items-center gap-1">
              <button type="button" className="min-w-0 flex-1 cursor-pointer truncate rounded-[var(--r-ctl)] px-2 py-1.5 text-left text-label hover:bg-raise"
                onClick={() => { apply(l.data); setNote(`Opened “${l.name}”.`); close(); }}>{l.name}</button>
              <button type="button" className="cursor-pointer rounded-[4px] px-1.5 text-caption text-dim hover:text-text" aria-label={`Save over ${l.name}`} onClick={() => void save(l.name)}>Update</button>
              <button type="button" className="cursor-pointer rounded-[4px] px-1.5 text-caption text-loss" aria-label={`Delete ${l.name}`} onClick={() => void drop(l.name)}>Delete</button>
            </li>)}
          </ul>
          {list && !list.length && <p className="hint">No saved layouts yet. A layout keeps the timeframe, what is switched on and this chart’s drawings.</p>}
          {note && <p className="hint" role="status">{note}</p>}
        </div>}
      </Menu>
    </span>
  );
}
