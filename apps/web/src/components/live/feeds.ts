"use client";

import { useCallback, useEffect, useState } from "react";
import {
  buildSlices, DEPTH_MS, fetchBooks, fetchCloses, fetchIndex, fetchOpenInterest, fetchTicker, nearest, TICKER_MS, type TickerQuote,
} from "@/lib/live/binanceOptions";
import type { Chain, Closes, Level, Slice } from "@/lib/live/types";

export type Feed = {
  chain: Chain | null;
  /** Expiry moments, nearest first, and the one the books are read for. */
  expiries: { value: string; label: string }[];
  expiry: string;
  closes: Closes | null;
  status: string;
  error: string;
  /** The user has to log in to the broker first. */
  login: boolean;
};

const empty: Feed = { chain: null, expiries: [], expiry: "", closes: null, status: "", error: "", login: false };
const day = (moment: string) => moment.slice(0, 10);

/** Feed state that belongs to one underlying and expiry, so a switch never shows the last one's quotes. */
function useFeedState(on: boolean, key: string) {
  const [state, setState] = useState({ key, feed: empty });
  const set = useCallback((next: Feed | ((f: Feed) => Feed)) => setState((s) =>
    ({ key, feed: typeof next === "function" ? next(s.key === key ? s.feed : empty) : next })), [key]);
  return [on && state.key === key ? state.feed : empty, set] as const;
}

/** ICICI Breeze through the desk's server, which holds the stream. `expiry` is "" for the nearest one. */
export function useIndiaFeed(on: boolean, code: string, expiry: string): Feed {
  const [feed, setFeed] = useFeedState(on, `${code}/${expiry}`);
  useEffect(() => {
    if (!on) return;
    setFeed({ ...empty, status: "Connecting to ICICI Breeze…" });
    let centre: number | undefined;
    let source: EventSource;
    let failed = 0;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    function open() {
      const params = new URLSearchParams({ code });
      if (expiry) params.set("expiry", expiry);
      if (centre) params.set("centre", String(centre));
      source = new EventSource("/api/live/breeze?" + params);
      source.addEventListener("meta", (e) => {
        const m = JSON.parse((e as MessageEvent).data);
        failed = 0;
        centre = m.centre;
        setFeed((f) => ({
          ...f, error: "", login: false, closes: m.closes ?? f.closes, expiry: `${m.expiry}T15:30:00+05:30`,
          expiries: m.expiries.map((d: string) => ({ value: `${d}T15:30:00+05:30`, label: d })),
          status: `Watching ${m.subscribed} ICICI streams`,
        }));
      });
      source.addEventListener("chain", (e) => {
        const m = JSON.parse((e as MessageEvent).data);
        const chain: Chain = m.chain;
        setFeed((f) => ({
          ...f,
          // A new connection starts empty, so the last picture stays until it has something.
          chain: chain.slices.length ? chain : f.chain,
          status: !m.connected ? "ICICI's stream dropped. Reconnecting…"
            : m.heard ? `${m.heard} of ${m.contracts} contracts have quoted${m.unknown ? `, ${m.unknown} messages not understood` : ""}`
              : "Connected. Waiting for the first quote. Outside 09:15 to 15:30 IST none arrive.",
        }));
      });
      source.addEventListener("problem", (e) => {
        const m = JSON.parse((e as MessageEvent).data);
        source.close();
        setFeed((f) => ({ ...f, error: m.error, login: !!m.login, status: "" }));
        if (!m.login && !stopped && ++failed <= 3) timer = setTimeout(open, 5000 * failed);
      });
      // The server ends each connection after a few minutes; EventSource opens the next one by itself.
      source.onerror = () => {
        // CLOSED means it was refused and will not try again, as after the desk's own sign in runs out.
        if (source.readyState === EventSource.CLOSED) {
          setFeed((f) => f.error ? f : { ...f, status: "", error: "The desk refused the live connection. Reload the page and sign in again." });
          return;
        }
        // The server ends each connection after a few minutes. The next is opened here, because EventSource's
        // own retry would reuse the first address, without the centre the strikes have since moved to.
        source.close();
        setFeed((f) => ({ ...f, status: "Reconnecting…" }));
        clearTimeout(timer);
        timer = setTimeout(open, 3000);
      };
    }
    open();
    return () => { stopped = true; clearTimeout(timer); source.close(); };
  }, [on, code, expiry, setFeed]);
  return feed;
}

/** Binance European options, straight from the browser. */
export function useCryptoFeed(on: boolean, base: string, expiry: string): Feed {
  const [feed, setFeed] = useFeedState(on, `${base}/${expiry}`);
  useEffect(() => {
    if (!on) return;
    setFeed({ ...empty, status: "Asking Binance…" });
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let quotes: TickerQuote[] = [], tickerAt = 0, oi = new Map<string, number>(), oiAt = 0;
    let closes: Closes | null = null;
    async function poll() {
      let wait = DEPTH_MS;
      try {
        closes ??= await fetchCloses(base, signal).catch(() => null);
        if (Date.now() - tickerAt >= TICKER_MS) {
          quotes = (await fetchTicker(signal)).filter((q) => q.base === base);
          tickerAt = Date.now();
        }
        const all = [...new Set(quotes.map((q) => q.expiry))].sort();
        const chosen = expiry && all.includes(expiry) ? expiry : all[0];
        if (!chosen) throw new Error(`Binance lists no open ${base} options.`);
        const shown = all.filter((e) => e >= chosen).slice(0, 3);
        const price = await fetchIndex(base, signal);
        if (Date.now() - oiAt >= 60_000) {
          oi = await fetchOpenInterest(base, chosen, signal).catch(() => new Map<string, number>());
          oiAt = Date.now();
        }
        const books: Map<string, Level[]> = await fetchBooks(nearest(quotes, chosen, price).map((q) => q.symbol), signal);
        if (signal.aborted) return;
        const slices: Slice[] = buildSlices(quotes, shown, books, oi, price);
        setFeed({
          chain: { at: new Date().toISOString(), slices }, closes, error: "", login: false, expiry: chosen,
          expiries: all.map((e) => ({ value: e, label: day(e) })),
          status: `${books.size} books read · index ${price.toLocaleString("en-US")}`,
        });
      } catch (e) {
        if (signal.aborted) return;
        setFeed((f) => ({ ...f, error: e instanceof Error ? e.message : "The Binance feed failed.", status: "" }));
        wait = 30_000;
      }
      timer = setTimeout(poll, wait);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [on, base, expiry, setFeed]);
  return feed;
}
