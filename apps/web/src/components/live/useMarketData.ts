"use client";

import { useEffect, useState } from "react";
import { minute } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";

export type BarsResult = { bars: SessionBar[]; source: string };

/** Reads `url` once, then again every `every` milliseconds (on the minute when a minute or more). */
export function useMarketData<T>(url: string, every: number, paused: boolean, day?: string) {
  const [state, set] = useState<{data?: T; error?: string; login?: boolean}>({});
  useEffect(() => {
    if (!url || paused) return;
    if (!every) set({});
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(every ? 45_000 : 115_000)])});
        const data = await response.json();
        if (signal.aborted) return;
        if (!response.ok) {
          set((old) => ({data: every ? old.data : undefined, error: data.error || "No data returned.", login: data.login}));
          if (response.status < 500) return;
        } else set({data});
      } catch {
        if (!signal.aborted) set((old) => ({data: every ? old.data : undefined, error: "The market data request did not finish."}));
      }
      if (every && !signal.aborted) timer = setTimeout(refresh, every < minute ? every : every - Date.now() % minute + 3000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, paused, every, day]);
  return state;
}
