"use client";

import { useEffect, useState } from "react";

/** One read of past sessions from the server. An empty address reads nothing. */
export function useSeries<T>(url: string) {
  const [state, set] = useState<{ url: string; data?: T; error?: string }>({ url: "" });
  useEffect(() => {
    if (!url) return;
    const ctrl = new AbortController();
    fetch(url, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(115_000)]) })
      .then(async (r) => {
        const data = await r.json();
        if (!ctrl.signal.aborted) set(r.ok ? { url, data } : { url, error: data.error || "No data returned." });
      })
      .catch(() => { if (!ctrl.signal.aborted) set({ url, error: "The request did not finish. Reload the page to try again." }); });
    return () => ctrl.abort();
  }, [url]);
  return state.url === url ? state : { url };
}
