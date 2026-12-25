"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { stocks as shortcuts } from "@/lib/live/session";
import type { Instrument } from "@/lib/markets";

export type ShareHit = { code: string; symbol: string; name: string };

/** NSE shares matching the typed text, from ICICI's daily list. */
export function useShareSearch(text: string) {
  const [state, set] = useState<{ q: string; hits: ShareHit[]; error?: string }>({ q: "", hits: [] });
  const q = text.trim();
  useEffect(() => {
    if (q.length < 2) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/live/stocks?" + new URLSearchParams({ q }), { signal: ctrl.signal })
        .then((r) => r.json()).then((r) => { if (!ctrl.signal.aborted) set({ q, hits: r.stocks ?? [], error: r.error }); })
        .catch(() => { if (!ctrl.signal.aborted) set({ q, hits: [], error: "The stock search did not answer." }); });
    }, 250);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [q]);
  return q.length < 2 ? { hits: [], error: undefined, waiting: false } : { hits: state.hits, error: state.error, waiting: state.q !== q };
}

/** The company name and NSE symbol of a stock that is not one of the shortcuts. */
export function useShare(code: string): ShareHit | null {
  const [hit, set] = useState<ShareHit | null>(null);
  useEffect(() => {
    set(null);
    if (!code || shortcuts.some(([c]) => c === code)) return;
    const ctrl = new AbortController();
    fetch("/api/live/stocks?" + new URLSearchParams({ code }), { signal: ctrl.signal })
      .then((r) => r.json()).then((r) => { if (!ctrl.signal.aborted) set(r.stocks?.[0] ?? null); })
      .catch(() => { /* the code alone still opens the chart */ });
    return () => ctrl.abort();
  }, [code]);
  return hit?.code === code ? hit : null;
}

export function StockSearch({ go }: { go: (i: Instrument) => string }) {
  const [text, setText] = useState("");
  const { hits, error, waiting } = useShareSearch(text);
  const router = useRouter();
  const to = (s: ShareHit) => go({ venue: "india", symbol: s.code, label: s.name, stock: true });
  return (
    <form className="px-5 pb-1 pt-4" role="search" onSubmit={(e) => { e.preventDefault(); if (hits[0]) { setText(""); router.push(to(hits[0])); } }}>
      <label className="field">Find an Indian stock
        <input className="input" type="search" placeholder="Name or symbol, like Tata Steel" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {hits.length > 0 && (
        <ul aria-label="Matching stocks" className="mt-2 max-h-[320px] overflow-y-auto rounded-[var(--r-ctl)] border border-line-strong">
          {hits.map((s) => (
            <li key={s.code} className="border-b border-line-soft last:border-b-0">
              <Link href={to(s)} onClick={() => setText("")} className="block px-3 py-2 text-[15px] leading-snug hover:bg-raise">
                <span className="block font-medium">{s.symbol}</span><span className="block text-[13.5px] text-dim">{s.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {text.trim().length > 1 && !hits.length && <p className="hint mt-2">{error || (waiting ? "Searching…" : "No NSE share matches that.")}</p>}
    </form>
  );
}
