"use client";

import { useEffect, useState } from "react";

/** What is drawn over the price. */
export type Overlay = "levels" | "update" | "next15" | "tomorrow" | "opening";
const FIRST: Record<Overlay, boolean> = { levels: true, update: false, next15: false, tomorrow: false, opening: false };
const KEY = "tl-overlays";

/** The choice is kept in this browser. */
export function useOverlays() {
  const [on, set] = useState(FIRST);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (saved) set(Object.fromEntries(Object.entries(FIRST).map(([k, v]) => [k, typeof saved[k] === "boolean" ? saved[k] : v])) as typeof FIRST);
    } catch { /* storage is blocked: keep the first choice */ }
  }, []);
  const flip = (name: Overlay) => set((old) => {
    const next = { ...old, [name]: !old[name] };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* nothing to remember it in */ }
    return next;
  });
  const replace = (saved: Record<string, boolean>) => set(() => {
    const next = Object.fromEntries(Object.entries(FIRST).map(([k, v]) => [k, typeof saved[k] === "boolean" ? saved[k] : v])) as typeof FIRST;
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* nothing to remember it in */ }
    return next;
  });
  return [on, flip, replace] as const;
}
