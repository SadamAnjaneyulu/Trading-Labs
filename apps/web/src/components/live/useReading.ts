"use client";

import { useEffect, useState } from "react";

const STEP = 5 * 60_000;

/** Reads once, then again just after each 5 minute bar closes. An older reading stays on screen if one read fails. */
export function useReading<T extends { final: boolean }>(url: string, on: boolean) {
  const [state, set] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    if (!on) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let again = true;
      try {
        const r = await fetch(url, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(115_000)]) });
        const data = await r.json();
        if (ctrl.signal.aborted) return;
        if (r.ok) { set({ data }); again = !data.final; }
        else {
          set((old) => ({ data: old.data, error: data.error || "No reading returned." }));
          again = r.status !== 401;
        }
      } catch {
        if (!ctrl.signal.aborted) set((old) => ({ data: old.data, error: "The reading did not finish. It will be tried again." }));
      }
      // Indian clock time is a whole number of 5 minute steps from UTC, so the next close is the next step.
      if (again && !ctrl.signal.aborted) timer = setTimeout(read, STEP - (Date.now() % STEP) + 15_000);
    }
    void read();
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [url, on]);
  return state;
}
