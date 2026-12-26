"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { sessionInput } from "@/lib/live/session";
import type { View } from "@/lib/live/view";
import { kinds, noOptions, parseInstrument, WATCH, type Instrument } from "@/lib/markets";
import { usTicker } from "@/lib/live/session";
import { SECTIONS } from "@/lib/nav";
import { BookStudy } from "./BookStudy";
import { StockSearch, useShare } from "./StockSearch";
import { LiveOptions } from "./live/LiveOptions";
import { GarchPanel } from "./live/GarchPanel";
import { SessionPanel } from "./live/SessionPanel";
import { VixRealised } from "./live/VixRealised";
import { StoredNext, StoredSeries, StoredUS } from "./live/StoredUS";
import { OrderBook } from "./OrderBook";
import { TabRow } from "./SectionTabs";

const TABS = SECTIONS.find((s) => s.label === "Markets")!.tabs;
const HOME = "/app/markets", PAST = "/app/markets/past", GARCH = "/app/markets/garch";
const OPTION_VIEWS: Record<string, View> = {
  [HOME]: "Day", "/app/markets/chain": "Pricing", "/app/markets/volatility": "Volatility", [GARCH]: "Garch", "/app/markets/book": "Depth", "/app/markets/positioning": "Positioning",
};
const KEY = "tl-instrument";
const LIST_KEY = "tl-watchlist";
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
  const typed = (g: { title: string }) => (at.stock && g.title === "Indian stocks") || (at.us === "stock" && g.title === "US stocks");
  const home = WATCH.find((g) => g.items.some((i) => id(i) === id(at)) || typed(g))?.title ?? "";
  const [open, setOpen] = useState(home);
  useEffect(() => { setOpen(home); }, [home]);
  return (
    <>
      <StockSearch go={go} />
      <div className="mt-3 border-t border-line">
        {WATCH.map((g) => {
          const items = [...g.items, ...(typed(g) && !g.items.some((i) => i.symbol === at.symbol) ? [at] : [])];
          const shown = open === g.title, here = g.title === home;
          return (
            <section key={g.title} aria-label={g.title} className="border-b border-line">
              <h2>
                <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? "" : g.title)} className="flex min-h-[52px] w-full cursor-pointer items-center gap-3 px-5 py-2 text-left hover:bg-raise">
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={`flex-none text-mute transition-transform ${shown ? "rotate-90" : ""}`}><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
                  <span className="min-w-0 grow"><span className="block text-lead font-semibold">{g.title}</span>{here && !shown && <span className="block truncate text-label text-accent">{at.label}</span>}</span>
                  <span className="flex-none text-caption text-mute">{g.source}</span>
                </button>
              </h2>
              {shown && (
                <ul className="pb-2">
                  {items.map((i) => {
                    const on = id(i) === id(at);
                    return (
                      <li key={i.symbol}>
                        <Link href={go(i)} onClick={swap} aria-current={on ? "true" : undefined} className={`flex min-h-[40px] items-center pl-[42px] pr-5 text-body ${on ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:bg-raise hover:text-text"}`}>{i.label}</Link>
                      </li>
                    );
                  })}
                  {g.title === "US stocks" && <li className="px-5 pl-[42px] pt-1"><TickerBox go={go} /></li>}
                  {g.title === "US stored" && <li className="px-5 pl-[42px] pt-1 text-label leading-snug text-mute">Prices imported under <Link className="underline" href="/app/data">Data</Link>.</li>}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

/** Type any US ticker, such as AMD or BRK.B, to open it from Yahoo Finance. */
function TickerBox({ go }: { go: (i: Instrument) => string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const symbol = text.trim().toUpperCase(), ok = usTicker.test(symbol);
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) { router.push(go({ venue: "us", symbol, label: symbol, us: "stock" })); setText(""); } }}>
      <input className="input h-8 !w-28 uppercase" aria-label="US ticker" placeholder="Ticker" value={text} maxLength={8} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="btn btn-sm" disabled={!ok}>Open</button>
    </form>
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
  const [list, setList] = useState(true);
  useEffect(() => {
    try { setLast(parseInstrument(localStorage.getItem(KEY))); } catch { /* storage is blocked: open on the first instrument */ }
    try { if (localStorage.getItem(LIST_KEY) === "0") setList(false); } catch { /* keep it shown */ }
    setReady(true);
  }, []);
  const showList = (on: boolean) => { setList(on); try { localStorage.setItem(LIST_KEY, on ? "1" : "0"); } catch { /* nothing to remember it in */ } };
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
  const study = path === GARCH ? (s: { market: string; symbol: string }) => <GarchPanel key={`${s.market}:${s.symbol}`} market={s.market} symbol={s.symbol} /> : null;
  const sessions = stored.market && stored.symbol ? { market: stored.market, symbol: stored.symbol } : null;

  return (
    <div className={`bg-panel lg:grid lg:min-h-[calc(100vh-53px)] ${list ? "lg:grid-cols-[260px_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)]"}`}>
      {list && (
        <aside aria-label="Instruments" className="hidden border-r border-line lg:block">
          <div className="sticky top-[53px] max-h-[calc(100vh-53px)] overflow-y-auto pb-6">
            <div className="flex items-center justify-between pl-4 pr-1.5 pt-2 text-caption text-mute">Watchlist
              <button type="button" className="btn-ghost btn-sm !px-2" aria-label="Hide the watchlist" title="Hide the watchlist" onClick={() => showList(false)}>‹</button>
            </div>
            <List at={{ ...at, label }} go={go} />
          </div>
        </aside>
      )}
      <div className="min-w-0">
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3 px-4 pb-3 pt-5 md:px-7">
          {!list && <button type="button" className="btn btn-sm hidden lg:inline-flex" onClick={() => showList(true)}>› Watchlist</button>}
          <h1 className="text-page font-semibold leading-tight tracking-[-.01em]">{past ? "Past days" : label}</h1>
          {!past && path === HOME && choices.length > 1 && (
            <div role="group" aria-label="Price shown" className="flex rounded-[var(--r-ctl)] border border-line-strong p-0.5">
              {choices.map(([k, label]) => <button key={k} type="button" aria-pressed={k === product} onClick={() => setKind(k)} className={`h-8 cursor-pointer rounded-[4px] px-3 text-label ${k === product ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{label}</button>)}
            </div>
          )}
          {!past && dated && path === HOME && listed.dates.length > 0 && (
            <label className="flex items-center gap-2 text-label text-dim">Contract
              <select className="input num !w-auto" value={contract} onChange={(e) => setExpiry(e.target.value)}>{listed.dates.map((d) => <option key={d}>{d}</option>)}</select>
            </label>
          )}
          {!past && (at.venue !== "us" || at.us) && !(study && none) && !(book && coin) && <button type="button" className="btn btn-sm ml-auto" aria-pressed={paused} onClick={() => setPaused(!paused)}>{paused ? "Resume" : "Pause"}</button>}
        </div>
        <details className="border-y border-line lg:hidden" key={key + path}>
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-body font-medium">Change instrument</summary>
          <div className="max-h-[60vh] overflow-y-auto pb-4"><List at={{ ...at, label }} go={go} /></div>
        </details>
        <div className="md:px-4"><TabRow label="Views of this instrument" tabs={TABS.map((t) => ({ ...t, href: `${t.href}?at=${encodeURIComponent(key)}` }))} current={`${path}?at=${encodeURIComponent(key)}`} /></div>

        <div className="space-y-6 px-4 pb-10 pt-6 md:px-7">
          {children}
          {ready && view && (
            <>
              {path === HOME && (at.us ? <SessionPanel key={`us:${at.us}:${at.symbol}`} venue="us" paused={paused} profile="" name={label}
                  query={new URLSearchParams({ venue: "us", product: at.us, symbol: at.symbol }).toString()} />
                : at.venue === "us" ? <><StoredUS key={at.symbol} product={at.symbol} /><StoredNext key={`next:${at.symbol}`} product={at.symbol} /></>
                : dated && !contract ? <p className="hint">{listed.error || "Reading the listed futures."}</p>
                : input && <SessionPanel key={input.query} venue={at.venue} paused={paused} {...input} name={label} profile={share ? series : input.profile} share={at.stock ? at.symbol : ""} />)}
              {book && (
                <div role="group" aria-label="Which order book" className="flex w-fit rounded-[var(--r-ctl)] border border-line-strong p-0.5">
                  {[true, false].map((c) => <button key={String(c)} type="button" aria-pressed={coin === c} onClick={() => setCoin(c)} className={`h-8 cursor-pointer rounded-[4px] px-3 text-label ${coin === c ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{c ? "The coin" : "Its options"}</button>)}
                </div>
              )}
              {book && coin && <><OrderBook key={at.symbol} coin={at.symbol} /><BookStudy /></>}
              {none ? path !== HOME && !study && <p className="text-lead text-dim">{none}{path === "/app/markets/book" && <> Books you recorded are under <Link className="underline" href={`${PAST}?show=book`}>Past days</Link>.</>}</p>
                : !(book && coin) && <LiveOptions key={key} where={at.venue as "india" | "crypto"} symbol={at.symbol} paused={paused} view={view} />}
            </>
          )}
          {ready && study && (at.us ? <p className="hint">No stored series is matched to {label}. Import its daily prices under Data.</p>
            : at.venue === "us" ? <StoredSeries key={at.symbol} product={at.symbol}>{(row) => study(row)}</StoredSeries>
            : sessions ? study(sessions)
            : <p className="hint">No stored series is matched to {label}. Import its daily prices under Data.</p>)}
          {ready && path === "/app/markets/volatility" && sessions?.market === "nse" && sessions.symbol === "NIFTY" && <VixRealised />}
        </div>
      </div>
    </div>
  );
}
