"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { OPTIONS_POLL_MS, type OptionsSnapshot } from "@/lib/live/deribitOptions";
import { publishTick } from "@/lib/live/indexTick";
import type { Chain, Closes } from "@/lib/live/types";
import { mergeChain } from "@/lib/live/view";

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
  disconnected?: boolean;
  /** Seconds between ICICI's time stamp on a book and its arrival at the desk's server. */
  lag?: number | null;
};

const empty: Feed = { chain: null, expiries: [], expiry: "", closes: null, status: "", error: "", login: false };
const day = (moment: string) => moment.slice(0, 10);

// The page opens one feed for an underlying. What it last read is kept here, so the panel beside the chart can show
// it without opening a second stream.
const latest = new Map<string, Feed>();
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };
const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function useShared(on: boolean, key: string, feed: Feed) {
  useEffect(() => { if (on) { latest.set(key, feed); tell(); } }, [on, key, feed]);
  useEffect(() => () => { latest.delete(key); tell(); }, [key]);
}

/** The feed the page already holds for `venue:symbol`, or undefined when it holds none. */
export function useSharedFeed(key: string): Feed | undefined {
  return useSyncExternalStore(listen, () => latest.get(key), () => undefined);
}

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
          disconnected: !m.connected || !chain.slices.length,
          lag: m.lag,
          status: !m.connected ? "ICICI's stream dropped. Reconnecting…"
            : m.heard ? `${m.heard} of ${m.contracts} contracts have quoted${m.unknown ? `, ${m.unknown} messages not understood` : ""}`
              : "Connected. Waiting for the first quote. Outside 09:15 to 15:30 IST none arrive.",
        }));
      });
      source.addEventListener("index", (e) => publishTick(code, JSON.parse((e as MessageEvent).data)));
      source.addEventListener("tick", (e) => {
        const delta: Chain = JSON.parse((e as MessageEvent).data).chain;
        setFeed((f) => ({ ...f, chain: f.chain ? mergeChain(f.chain, delta) : delta, disconnected: false }));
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
        setFeed((f) => ({ ...f, disconnected: true, status: "Reconnecting…" }));
        clearTimeout(timer);
        timer = setTimeout(open, 3000);
      };
    }
    open();
    return () => { stopped = true; clearTimeout(timer); source.close(); };
  }, [on, code, expiry, setFeed]);
  useShared(on, `india:${code}`, feed);
  return feed;
}

/** Deribit crypto options through the desk's authenticated feed. */
export function useCryptoFeed(on: boolean, base: string, expiry: string): Feed {
  const [feed, setFeed] = useFeedState(on, `${base}/${expiry}`);
  useEffect(() => {
    if (!on) return;
    setFeed({ ...empty, status: "Asking Deribit…" });
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const params = new URLSearchParams({ base });
    if (expiry) params.set("expiry", expiry);
    async function poll() {
      let wait = OPTIONS_POLL_MS;
      try {
        const response = await fetch("/api/live/deribit?" + params, {
          cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
        });
        const body = await response.json().catch(() => null) as (OptionsSnapshot & { error?: string }) | null;
        if (signal.aborted) return;
        if (!response.ok || !body?.chain) {
          const error = body?.error ?? "The desk could not load Deribit options.";
          setFeed((f) => ({ ...f, error, status: "" }));
          if (response.status === 401 || response.status === 400) return;
          const retry = Number(response.headers.get("Retry-After"));
          wait = Number.isFinite(retry) && retry > 0 ? Math.min(retry * 1000, 2_147_483_647) : 30_000;
        } else {
          const { chain, closes, expiry: chosen, expiries, price, books } = body;
          const bookStatus = books ? `${books} books read` : "Top-of-book quotes only";
          setFeed((f) => ({
            chain, closes: closes ?? f.closes, expiry: chosen, error: "", login: false,
            expiries: expiries.map((e) => ({ value: e, label: day(e) })),
            status: `${bookStatus} · index ${price.toLocaleString("en-US")}${closes || f.closes ? "" : " · daily closes unavailable"}`,
          }));
        }
      } catch (e) {
        if (signal.aborted) return;
        const error = e instanceof Error && e.name === "TimeoutError"
          ? "The desk's Deribit feed timed out. Retrying shortly."
          : "The browser could not reach the desk's Deribit feed. Retrying shortly.";
        setFeed((f) => ({ ...f, error, status: "" }));
        wait = 30_000;
      }
      timer = setTimeout(poll, wait);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [on, base, expiry, setFeed]);
  useShared(on, `crypto:${base}`, feed);
  return feed;
}
