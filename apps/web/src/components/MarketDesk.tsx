"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { sessionInput } from "@/lib/live/session";
import type { View } from "@/lib/live/view";
import { kinds, noOptions, parseInstrument, WATCH, type Instrument } from "@/lib/markets";
import { SECTIONS } from "@/lib/nav";
import { BookStudy } from "./BookStudy";
import { StockSearch, useShare } from "./StockSearch";
import { LiveOptions } from "./live/LiveOptions";
import { GarchPanel } from "./live/GarchPanel";
import { PriceSimulation } from "./live/PriceSimulation";
import { SessionPanel } from "./live/SessionPanel";
import { SimilarDays } from "./live/SimilarDays";
import { VixRealised } from "./live/VixRealised";
import { StoredNext, StoredSeries, StoredUS } from "./live/StoredUS";
import { OrderBook } from "./OrderBook";
import { TabRow } from "./SectionTabs";

const TABS = SECTIONS.find((s) => s.label === "Markets")!.tabs;
const HOME = "/app/markets", PAST = "/app/markets/past", GARCH = "/app/markets/garch", MONTE = "/app/markets/montecarlo";
const OPTION_VIEWS: Record<string, View> = {
  [HOME]: "Day", "/app/markets/chain": "Pricing", "/app/markets/volatility": "Volatility", [GARCH]: "Garch", [MONTE]: "MonteCarlo", "/app/markets/book": "Depth", "/app/markets/positioning": "Positioning",
};
const KEY = "tl-instrument";
const FIRST = WATCH[0].items[0];
const id = (i: Instrument) => `${i.venue}:${i.symbol}`;

/** Listed expiries of a dated future, soonest first. */
function useExpiries(on: boolean, venue: string, symbol: string) {
  const [state, set] = useState<{ dates: string[]; error?: string }>({ dates: [] });
  useEffect(() => {
    set({ dates: [] });
    if (!on) return;
    const ctrl = new AbortController();
    fetch("/api/live/futures?" + new URLSearchParams({ venue, symbol }), { signal: ctrl.signal })
      .then((r) => r.json()).then((r) => { if (!ctrl.signal.aborted) set({ dates: r.dates ?? [], error: r.error }); })
      .catch(() => { if (!ctrl.signal.aborted) set({ dates: [], error: "Could not read the contract list." }); });
    return () => ctrl.abort();
  }, [on, venue, symbol]);
  return state;
}

function List({ at, go }: { at: Instrument; go: (i: Instrument) => string }) {
  const live = usePathname() !== PAST;
  // A live view is drawn here in the browser and only the address changes, so the server is not asked.
  const swap = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!live || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    window.history.pushState(null, "", e.currentTarget.getAttribute("href"));
  };
  // One group is open at a time, so the whole list fits without scrolling. It starts on the chosen instrument's group.
  const home = WATCH.find((g) => (g.items.some((i) => id(i) === id(at)) || (at.stock && g.title === "Indian stocks")))?.title ?? "";
  const [open, setOpen] = useState(home);
  useEffect(() => { setOpen(home); }, [home]);
  return (
    <>
      <StockSearch go={go} />
      <div className="mt-3 border-t border-line">
        {WATCH.map((g) => {
          const items = [...g.items, ...(g.title === "Indian stocks" && at.stock && !g.items.some((i) => i.symbol === at.symbol) ? [at] : [])];
          const shown = open === g.title, here = g.title === home;
          return (
            <section key={g.title} aria-label={g.title} className="border-b border-line">
              <h2>
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => setOpen(shown ? "" : g.title)}
                  className={`flex min-h-[50px] w-full cursor-pointer items-center gap-2.5 px-4 py-2 text-left transition-colors ${shown ? "bg-desk/80" : "hover:bg-raise/70"}`}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={`flex-none text-mute transition-transform duration-150 ${shown ? "rotate-90 text-accent" : ""}`}><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
                  <span className="min-w-0 grow">
                    <span className="block text-[14.5px] font-bold tracking-[-0.01em] text-text">{g.title}</span>
                    {here && !shown && <span className="block truncate text-[13px] font-medium text-accent">{at.label}</span>}
                  </span>
                  <span className="chip flex-none !bg-panel !px-1.5 !py-px !text-[11.5px]">{g.source}</span>
                </button>
              </h2>
              {shown && (
                <ul className="space-y-0.5 bg-desk/35 px-2 py-2">
                  {items.map((i) => {
                    const on = id(i) === id(at);
                    return (
                      <li key={i.symbol}>
                        <Link
                          href={go(i)}
                          onClick={swap}
                          aria-current={on ? "true" : undefined}
                          className={`relative flex min-h-9 items-center rounded-[7px] pl-7 pr-3 text-[14.5px] transition-colors ${
                            on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:bg-raise hover:text-text"
                          }`}
                        >
                          {on && <span aria-hidden className="absolute inset-y-1.5 left-1.5 w-[3px] rounded-full bg-accent" />}
                          {i.label}
                        </Link>
                      </li>
                    );
                  })}
                  {g.venue === "us" && <li className="px-3 pb-1 pt-2 text-[13px] leading-snug text-mute">No live US feed is connected yet. These open the US prices you imported under <Link className="underline" href="/app/data">Data</Link>.</li>}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

/**
 * Every Markets page: the instruments on the left, the views of the chosen one as tabs. It stays mounted while
 * the tabs change, so the live feed is opened once. The address holds the instrument, so a page can be shared.
 */
export function MarketDesk({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const asked = parseInstrument(useSearchParams().get("at"));
  const [last, setLast] = useState<Instrument | null>(null);
  const [ready, setReady] = useState(false);
  const [kind, setKind] = useState("");
  const [expiry, setExpiry] = useState("");
  const [paused, setPaused] = useState(false);
  const [coin, setCoin] = useState(true);
  useEffect(() => {
    try { setLast(parseInstrument(localStorage.getItem(KEY))); } catch { /* storage is blocked: open on the first instrument */ }
    setReady(true);
  }, []);
  const at = asked ?? last ?? FIRST, key = id(at);
  useEffect(() => {
    if (!asked) return;
    setLast(asked);
    try { localStorage.setItem(KEY, id(asked)); } catch { /* nothing to remember it in */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the text names the instrument
  }, [asked && id(asked)]);
  useEffect(() => { setKind(""); setExpiry(""); setPaused(false); }, [key]);

  const past = path === PAST, view = OPTION_VIEWS[path];
  const choices = kinds(at), product = choices.some(([k]) => k === kind) ? kind : choices[0]?.[0] ?? "";
  const dated = product === "future" && at.venue !== "us";
  const listed = useExpiries(dated && path === HOME, at.venue, at.symbol);
  const contract = listed.dates.includes(expiry) ? expiry : listed.dates[0] ?? "";
  const go = (i: Instrument) => `${past ? HOME : path}?at=${encodeURIComponent(id(i))}`;
  const none = noOptions(at);
  const input = at.venue === "us" ? null : sessionInput(at.venue, product, at.symbol, contract);
  const book = path === "/app/markets/book" && at.venue === "crypto";
  // The stored series behind this instrument, for the views that count past sessions.
  const share = useShare(at.stock ? at.symbol : "");
  const label = share?.name ?? at.label;
  const series = share ? new URLSearchParams({ market: "nse", symbol: share.symbol }).toString()
    : at.venue === "us" ? "" : sessionInput(at.venue, at.stock ? "stock" : at.venue === "india" ? "cash" : kind === "perp" ? "perp" : "spot", at.symbol).profile;
  const stored = Object.fromEntries(new URLSearchParams(series)) as { market?: string; symbol?: string };
  const study = path === GARCH ? (s: { market: string; symbol: string }) => <GarchPanel key={`${s.market}:${s.symbol}`} market={s.market} symbol={s.symbol} />
    : path === MONTE ? (s: { market: string; symbol: string }) => <PriceSimulation key={`${s.market}:${s.symbol}`} market={s.market} symbol={s.symbol} /> : null;
  const sessions = stored.market && stored.symbol ? { market: stored.market, symbol: stored.symbol } : null;

  return (
    <div className="bg-panel lg:grid lg:min-h-[calc(100vh-57px)] lg:grid-cols-[280px_minmax(0,1fr)]">
      <aside aria-label="Instruments" className="hidden border-r border-line lg:block"><div className="sticky top-[57px] max-h-[calc(100vh-57px)] overflow-y-auto pb-6"><List at={{ ...at, label }} go={go} /></div></aside>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line-soft px-4 pb-3 pt-5 md:px-7">
          <h1 className="text-[26px] font-bold leading-tight tracking-[-0.02em]">{past ? "Past days" : label}</h1>
          {!past && path === HOME && choices.length > 1 && (
            <div role="group" aria-label="Price shown" className="seg-group">
              {choices.map(([k, label]) => <button key={k} type="button" aria-pressed={k === product} onClick={() => setKind(k)} className={`seg-btn ${k === product ? "seg-btn-on" : ""}`}>{label}</button>)}
            </div>
          )}
          {!past && dated && path === HOME && listed.dates.length > 0 && (
            <label className="flex items-center gap-2 text-[14px] font-medium text-dim">Contract
              <select className="input num !h-9 !w-auto" value={contract} onChange={(e) => setExpiry(e.target.value)}>{listed.dates.map((d) => <option key={d}>{d}</option>)}</select>
            </label>
          )}
          {!past && at.venue !== "us" && !(study && none) && !(book && coin) && (
            <button type="button" className="btn btn-sm ml-auto" aria-pressed={paused} onClick={() => setPaused(!paused)}>
              <span aria-hidden className={`size-2 rounded-full ${paused ? "bg-mute" : "animate-pulse bg-gain"}`} />
              {paused ? "Resume" : "Pause"}
            </button>
          )}
        </div>
        <details className="border-y border-line lg:hidden" key={key + path}>
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[15px] font-semibold">Change instrument</summary>
          <div className="max-h-[60vh] overflow-y-auto pb-4"><List at={{ ...at, label }} go={go} /></div>
        </details>
        <div className="bg-panel/80 md:px-4"><TabRow label="Views of this instrument" tabs={TABS.map((t) => ({ ...t, href: `${t.href}?at=${encodeURIComponent(key)}` }))} current={`${path}?at=${encodeURIComponent(key)}`} /></div>

        <div className="space-y-6 px-4 pb-10 pt-6 md:px-7">
          {children}
          {ready && view && (
            <>
              {path === HOME && (at.venue === "us" ? <><StoredUS key={at.symbol} product={at.symbol} /><StoredNext key={`next:${at.symbol}`} product={at.symbol} /></>
                : dated && !contract ? <p className="hint">{listed.error || "Reading the listed futures."}</p>
                : input && <SessionPanel key={input.query} venue={at.venue} paused={paused} {...input} name={label} profile={share ? series : input.profile} share={at.stock ? at.symbol : ""} />)}
              {book && (
                <div role="group" aria-label="Which order book" className="seg-group w-fit">
                  {[true, false].map((c) => <button key={String(c)} type="button" aria-pressed={coin === c} onClick={() => setCoin(c)} className={`seg-btn ${coin === c ? "seg-btn-on" : ""}`}>{c ? "The coin" : "Its options"}</button>)}
                </div>
              )}
              {book && coin && <><OrderBook key={at.symbol} coin={at.symbol} /><BookStudy /></>}
              {none ? path !== HOME && !study && <p className="text-[16px] text-dim">{none}{path === "/app/markets/book" && <> Books you recorded are under <Link className="underline" href={`${PAST}?show=book`}>Past days</Link>.</>}</p>
                : !(book && coin) && <LiveOptions key={key} where={at.venue as "india" | "crypto"} symbol={at.symbol} paused={paused} view={view} />}
            </>
          )}
          {ready && study && (at.venue === "us" ? <StoredSeries key={at.symbol} product={at.symbol}>{(row) => study(row)}</StoredSeries>
            : sessions ? study(sessions)
            : <p className="hint">No stored series is matched to {label}. Import its daily prices under Data.</p>)}
          {ready && path === "/app/markets/similar" && <SimilarDays paused={paused} nifty={at.venue === "india" && at.symbol === "NIFTY" && !at.stock} />}
          {ready && path === "/app/markets/volatility" && sessions?.market === "nse" && sessions.symbol === "NIFTY" && <VixRealised />}
        </div>
      </div>
    </div>
  );
}
