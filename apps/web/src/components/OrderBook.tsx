"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CRYPTO_MARKETS, type CryptoMarket } from "@/lib/binance";
import {
  bookStream, CSV_LEVELS, depthUrl, HEAT_ROWS, HORIZONS, KEEP, LocalBook, parseChange, parseTrade, priceStep, SIGNALS, study, takeSample, toCsv, tradeStream,
  type Level, type Sample,
} from "@/lib/orderbook";
import { ASK, BID, BookTape, size } from "./BookTape";
import { ErrorNote, Kpi, SectionHead } from "./ui";

const POPULAR = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT"];
const QUIET_MS = 60_000;             // reconnect when a stream goes silent this long
const RELOAD_MS = 30_000;            // at most one new snapshot in this time when the price leaves the known range
const SPANS = [[120, "2 min"], [600, "10 min"], [1800, "30 min"]] as const;
const LADDER = 12;
type Status = "connecting" | "live" | "reconnecting";
export type BookView = { market: CryptoMarket; symbol: string };
type Live = { bids: Level[]; asks: Level[]; samples: Sample[]; step: number; decimals: number };
const NOTHING: Live = { bids: [], asks: [], samples: [], step: 0, decimals: 2 };

class Refused extends Error {}
async function fetchSnapshot(v: BookView, signal: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(depthUrl(v.market, v.symbol), { signal, cache: "no-store" });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error("Binance could not be reached from this browser. Check your connection, or whether your network blocks Binance.");
  }
  if (res.status === 400) throw new Refused(`Binance has no ${CRYPTO_MARKETS[v.market].label.toLowerCase()} pair called ${v.symbol}.`);
  if (res.status === 451) throw new Refused("Binance does not serve this market in your location.");
  if (res.status === 429 || res.status === 418) throw new Refused("Binance's request limit was reached. Wait a minute, then choose the pair again.");
  if (!res.ok) throw new Error(`Binance answered with HTTP ${res.status}.`);
  return res.json();
}

/** Keep one WebSocket open. Returns the way to close it. */
function keepOpen(url: string, on: { open?: () => void; message: (raw: string) => void; down?: (tries: number) => void }) {
  let ws: WebSocket, heard = Date.now(), tries = 0, done = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    const socket = (ws = new WebSocket(url));
    heard = Date.now();
    socket.onopen = () => on.open?.();
    socket.onmessage = (m) => {
      if (done || ws !== socket) return;
      heard = Date.now();
      tries = 0;
      on.message(String(m.data));
    };
    socket.onclose = () => {
      if (done || ws !== socket) return;
      on.down?.(++tries);
      retry = setTimeout(connect, Math.min(30_000, 500 * 2 ** tries));
    };
  };
  const watch = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN && Date.now() - heard > QUIET_MS) ws.close();
  }, 5000);
  connect();
  return () => {
    done = true;
    clearInterval(watch);
    clearTimeout(retry);
    ws.close();
  };
}

function useLiveBook(view: BookView) {
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<Live>(NOTHING);

  useEffect(() => {
    const stop = new AbortController(), book = new LocalBook(view.market);
    const bySec = new Map<number, { buy: number; sell: number }>();
    let samples: Sample[] = [], step = 0, sec = 0, syncing = false, synced = 0, fresh = false;
    setStatus("connecting");
    setError(null);
    setLive(NOTHING);

    const sync = async () => {
      if (syncing) return;
      syncing = true;
      for (let wait = 500; !stop.signal.aborted; wait = Math.min(30_000, wait * 2)) {
        try {
          const joined = book.load(await fetchSnapshot(view, stop.signal));
          if (stop.signal.aborted) return;
          synced = Date.now();
          if (joined) {
            const bid = book.side("bids")[0]?.[0], ask = book.side("asks")[0]?.[0];
            if (!bid || !ask) throw new Refused(`${view.symbol} has no two sided order book right now.`);
            const mid = (bid + ask) / 2;
            step ||= priceStep(Math.min(mid - book.low, book.high - mid, mid * 0.003), HEAT_ROWS - 10, 10 ** -book.decimals);
            fresh = true;
            setStatus("live");
            setError(null);
            break;
          }
        } catch (e) {
          if (stop.signal.aborted) return;
          setError((e as Error).message);
          if (e instanceof Refused) { shut(); return; }
        }
        await new Promise((r) => setTimeout(r, wait));
      }
      syncing = false;
    };

    const closeBook = keepOpen(bookStream(view.market, view.symbol), {
      open: () => { book.reset(); void sync(); },
      down: (tries) => {
        setStatus("reconnecting");
        book.reset();
        sec = 0;
        if (tries >= 3) setError("Binance's live stream could not be reached. Still trying.");
      },
      message: (raw) => {
        const c = parseChange(raw, view.symbol);
        if (!c) return;
        const now = Math.floor(c.E / 1000);
        // The book before the first change of a new second is the book at the end of the last one.
        if (book.synced && step && sec && now > sec) {
          const s = takeSample(book, sec, step);
          if (s && s.sec > (samples[samples.length - 1]?.sec ?? 0)) {
            Object.assign(s, bySec.get(sec));
            samples = [...samples.slice(1 - KEEP), s];
            for (const k of bySec.keys()) if (k <= sec) bySec.delete(k);
            const room = 20 * step;
            if (Date.now() - synced > RELOAD_MS && (s.mid - book.low < room || book.high - s.mid < room)) void sync();
          }
        }
        sec = now;
        const ok = book.apply(c);
        fresh = true;
        if (!ok && !syncing) { setStatus("reconnecting"); void sync(); }
      },
    });
    const closeTrades = keepOpen(tradeStream(view.market, view.symbol), {
      message: (raw) => {
        const t = parseTrade(raw, view.symbol);
        if (!t) return;
        const at = Math.floor(t.at / 1000), side = t.buy ? "buy" : "sell";
        // The two streams are not in step, so a trade can arrive just after its second was sampled.
        const done = samples.slice(-5).find((s) => s.sec === at);
        if (done) { done[side] += t.qty; return; }
        const slot = bySec.get(at) ?? { buy: 0, sell: 0 };
        slot[side] += t.qty;
        bySec.set(at, slot);
      },
    });
    const draw = setInterval(() => {
      if (!fresh || !book.synced) return;
      fresh = false;
      setLive({ bids: book.side("bids").slice(0, LADDER), asks: book.side("asks").slice(0, LADDER), samples, step, decimals: book.decimals });
    }, 250);
    const shut = () => {
      stop.abort();
      clearInterval(draw);
      closeBook();
      closeTrades();
    };
    return shut;
  }, [view]);

  return { status, error, live };
}

export function OrderBook({ coin = "BTC" }: { coin?: string }) {
  const [view, setView] = useState<BookView>({ market: "binance-perp", symbol: `${coin}USDT` });
  const [typed, setTyped] = useState(`${coin}USDT`);
  const [span, setSpan] = useState<number>(600);
  const { status, error, live } = useLiveBook(view);
  const { bids, asks, samples, step, decimals } = live;
  const last = samples[samples.length - 1];
  const pick = (symbol: string) => {
    const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    if (!s) return;
    setTyped(s);
    if (s !== view.symbol) setView({ ...view, symbol: s });
  };
  const usable = samples.filter((s) => s.levels.length === CSV_LEVELS).length;
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCsv(samples)], { type: "text/csv" }));
    a.download = `${view.symbol}-${view.market}-${new Date(samples[0].sec * 1000).toISOString().slice(0, 16).replace(/[:T]/g, "")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const recent = samples.slice(-10), bought = recent.reduce((n, s) => n + s.buy, 0), sold = recent.reduce((n, s) => n + s.sell, 0);
  const signed = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(0)}%`;

  return (
    <div className="space-y-5">
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); pick(typed); }}>
            <label className="field">Pair
              <input className="input w-36" list="crypto-pairs" value={typed} autoCapitalize="characters" spellCheck={false} onChange={(e) => setTyped(e.target.value)} onBlur={() => pick(typed)} />
            </label>
            <datalist id="crypto-pairs">{POPULAR.map((s) => <option key={s} value={s} />)}</datalist>
            <button className="btn" type="submit">Show</button>
          </form>
          <label className="field">Market
            <select className="input" value={view.market} onChange={(e) => setView({ ...view, market: e.target.value as CryptoMarket })}>
              {Object.entries(CRYPTO_MARKETS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
            </select>
          </label>
          <div role="group" aria-label="Time shown" className="flex flex-wrap gap-1">
            {SPANS.map(([s, name]) => (
              <button key={s} type="button" aria-pressed={span === s} className={span === s ? "btn px-2.5" : "btn-ghost px-2.5"} onClick={() => setSpan(s)}>{name}</button>
            ))}
          </div>
          <p role="status" className={`ml-auto inline-flex items-center gap-1.5 text-[14.5px] ${status === "reconnecting" ? "text-caution" : "text-dim"}`}>
            <span aria-hidden className={`size-1.5 rounded-full ${status === "live" ? "bg-gain" : status === "reconnecting" ? "bg-caution" : "bg-mute"}`} />
            {error && status !== "live" ? "Not connected" : status === "live" ? "Live" : status === "reconnecting" ? "Reconnecting" : "Connecting"}
          </p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {last && bids[0] && asks[0] ? (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi label="Middle price" value={((bids[0][0] + asks[0][0]) / 2).toFixed(decimals + 1)} note={`Bid ${bids[0][0].toFixed(decimals)}, ask ${asks[0][0].toFixed(decimals)}`} />
              <Kpi label="Spread" value={`${(((asks[0][0] - bids[0][0]) / last.mid) * 1e4).toFixed(3)} bps`} note="1 bps is 0.01%" />
              <Kpi label="Book lean, within 0.05%" value={last.band == null ? "Not covered" : signed(last.band)} note="Plus means more bids than asks" />
              <Kpi label="Trade flow, last 10 s" value={bought + sold > 0 ? signed((bought - sold) / (bought + sold)) : "No trades"} note={`Bought ${size(bought)}, sold ${size(sold)}`} />
            </div>
            <BookTape samples={samples} step={step} decimals={decimals} span={span} label={`${view.symbol} order book over time. The current levels are in the table below.`} />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[14.5px] text-dim">
              <Key rgb={BID}>Bids waiting</Key><Key rgb={ASK}>Asks waiting</Key>
              <span className="inline-flex items-center gap-2"><span aria-hidden className="h-0.5 w-4 bg-text" />Middle price</span>
              <span>Stronger colour means more size. One row is {step} wide. Your local time.</span>
            </div>
          </>
        ) : !error && <p className="hint min-h-40">Waiting for the first full second of the book.</p>}
      </section>

      {last && (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <DepthCurve sample={last} step={step} decimals={decimals} />
          <Ladder bids={bids} asks={asks} decimals={decimals} />
        </div>
      )}
      {last && <SignalTest samples={samples} />}
      {last && (
        <section className="panel flex flex-wrap items-center gap-3">
          <button type="button" className="btn" disabled={!usable} onClick={save}>Save {usable.toLocaleString("en-US")} samples as CSV</button>
          <p className="hint max-w-[72ch] min-w-60 flex-1">
            The top {CSV_LEVELS} levels once a second, for at most the last hour. Nothing is stored for you, so save before you leave or change the pair. Replay the file in{" "}
            <Link className="underline" href="/app/markets/past?show=book">Past days</Link>.
          </p>
        </section>
      )}
    </div>
  );
}

function Key({ rgb, children }: { rgb: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="h-2.5 w-8 rounded-sm" style={{ background: `linear-gradient(to right,color-mix(in srgb,var(--color-${rgb}) 10%,transparent),var(--color-${rgb}))` }} />{children}
    </span>
  );
}

/** How much is waiting between the middle and each price. */
function DepthCurve({ sample, step, decimals }: { sample: Sample; step: number; decimals: number }) {
  const [at, setAt] = useState<number | null>(null);
  const cum = useMemo(() => {
    const out = new Array<number>(sample.heat.length).fill(NaN);
    for (const dir of [-1, 1]) {
      let sum = 0;
      for (let i = HEAT_ROWS + (dir > 0 ? 1 : 0); i >= 0 && i < out.length; i += dir) {
        if (Number.isNaN(sample.heat[i])) break;
        out[i] = sum += sample.heat[i];
      }
    }
    return out;
  }, [sample]);
  const max = Math.max(...cum.filter((v) => v > 0), 1e-12), w = 1000 / cum.length;
  const y = (v: number) => 200 - (190 * v) / max;
  const area = (idx: number[]) => {
    const has = idx.filter((i) => !Number.isNaN(cum[i]));
    if (!has.length) return { line: "", fill: "" };
    const line = has.map((i, k) => `${k ? "L" : "M"}${i * w},${y(cum[i])}L${(i + 1) * w},${y(cum[i])}`).join("");
    return { line, fill: `${line}L${(has[has.length - 1] + 1) * w},200L${has[0] * w},200Z` };
  };
  const all = cum.map((_, i) => i), sides = [[BID, area(all.slice(0, HEAT_ROWS + 1))], [ASK, area(all.slice(HEAT_ROWS + 1))]] as const;
  const edge = (i: number) => (sample.row0 + i) * step;
  const text = at == null || Number.isNaN(cum[at]) ? null
    : at <= HEAT_ROWS ? `${size(cum[at])} bid down to ${edge(at).toFixed(decimals)} (${((edge(at) / sample.mid - 1) * 1e4).toFixed(1)} bps)`
      : `${size(cum[at])} offered up to ${edge(at + 1).toFixed(decimals)} (+${((edge(at + 1) / sample.mid - 1) * 1e4).toFixed(1)} bps)`;
  return (
    <section className="panel min-w-0 space-y-3">
      <SectionHead title="Size waiting around the price">How much a market order would have to eat to move the price that far.</SectionHead>
      <p className="num min-h-5 text-[14.5px] text-dim">{text ?? "Point at the curve to read it."}</p>
      <div className="flex gap-2">
        <div className="num flex w-12 flex-col justify-between text-right text-[13px] text-mute"><span>{size(max)}</span><span>0</span></div>
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" className="h-56 min-w-0 grow bg-desk" role="img" aria-label="Total bid and ask size by distance from the middle price"
          onPointerLeave={() => setAt(null)} onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setAt(Math.max(0, Math.min(cum.length - 1, Math.floor(((e.clientX - r.left) / r.width) * cum.length))));
          }}>
          {sides.map(([rgb, a]) => (
            <g key={rgb}>
              <path d={a.fill} fill={`var(--color-${rgb})`} fillOpacity=".18" />
              <path d={a.line} fill="none" stroke={`var(--color-${rgb})`} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </g>
          ))}
          {at != null && <line x1={(at + 0.5) * w} x2={(at + 0.5) * w} y1="0" y2="200" className="stroke-mute" vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      <div className="num flex justify-between pl-14 text-[13px] text-mute"><span>{edge(0).toFixed(decimals)}</span><span>{sample.mid.toFixed(decimals)}</span><span>{edge(cum.length).toFixed(decimals)}</span></div>
      <div className="flex gap-5 text-[14.5px] text-dim"><Key rgb={BID}>Bids</Key><Key rgb={ASK}>Asks</Key></div>
    </section>
  );
}

function Ladder({ bids, asks, decimals }: { bids: Level[]; asks: Level[]; decimals: number }) {
  const run = (rows: Level[]) => { let n = 0; return rows.map(([, q]) => (n += q)); };
  const b = run(bids), a = run(asks), max = Math.max(b[b.length - 1] ?? 0, a[a.length - 1] ?? 0, 1e-12);
  const bar = (v: number | undefined, rgb: string, to: string) => ({ background: `linear-gradient(to ${to},color-mix(in srgb,var(--color-${rgb}) 20%,transparent) ${((v ?? 0) / max) * 100}%,transparent 0)` });
  return (
    <section className="panel min-w-0 space-y-3">
      <SectionHead title="Levels now">The best {LADDER} prices on each side, updated four times a second.</SectionHead>
      <div className="table-wrap">
        <table className="table">
          <thead><tr>{["Total", "Size", "Bid", "Ask", "Size", "Total"].map((h, i) => <th key={i} className={i < 3 ? "!text-right" : ""}>{h}</th>)}</tr></thead>
          <tbody>
            {Array.from({ length: Math.max(bids.length, asks.length) }, (_, i) => (
              <tr key={i}>
                <td className="num" style={bar(b[i], BID, "left")}>{b[i] != null && size(b[i])}</td>
                <td className="num">{bids[i] && size(bids[i][1])}</td>
                <td className="num text-bid">{bids[i]?.[0].toFixed(decimals)}</td>
                <td className="num !text-left text-ask">{asks[i]?.[0].toFixed(decimals)}</td>
                <td className="num !text-left">{asks[i] && size(asks[i][1])}</td>
                <td className="num !text-left" style={bar(a[i], ASK, "right")}>{a[i] != null && size(a[i])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const STRICT = 3;       // |t| that stays rare when all 20 numbers are looked at together

function SignalTest({ samples }: { samples: Sample[] }) {
  const slot = Math.floor(samples.length / 5), current = useRef(samples);
  current.current = samples;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every five seconds is enough
  const { cells, spread } = useMemo(() => {
    const s = current.current;
    return { cells: study(s), spread: s.reduce((n, x) => n + ((x.ask - x.bid) / x.mid) * 1e4, 0) / Math.max(1, s.length) };
  }, [slot, samples[0]?.sec]);
  const sign = (v: number, d: number) => `${v > 0 ? "+" : ""}${v.toFixed(d)}`;
  return (
    <section className="panel min-w-0 space-y-3">
      <SectionHead title="Does the book say where the price goes next?">
        Each signal at the end of a second, against the move of the middle price after it. {samples.length.toLocaleString("en-US")} seconds collected since you opened this pair.
      </SectionHead>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Signal</th>{HORIZONS.map((h) => <th key={h} className="!text-right">Next {h} s</th>)}</tr></thead>
          <tbody>
            {SIGNALS.map(({ key, label }) => (
              <tr key={key}>
                <td>{label}</td>
                {cells[key].map((c, i) => (
                  <td key={i} className="num">
                    {c.corr == null ? (
                      <span className="text-mute">{c.independent < 30 ? `${c.independent} of 30` : "No movement"}</span>
                    ) : (
                      <>
                        <span className={c.t != null && Math.abs(c.t) >= STRICT ? "font-semibold text-text" : "text-mute"}>{sign(c.corr, 2)}</span>
                        <span className="block text-[13px] text-mute">t {c.t == null ? "n/a" : sign(c.t, 1)} · {c.strong == null ? "n/a" : `${sign(c.strong, 2)} bps`}</span>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="hint list-disc space-y-1 pl-5">
        <li>Top number: rank correlation, from −1 to +1. Bright means |t| is {STRICT} or more, which stays rare by luck even though {SIGNALS.length * HORIZONS.length} numbers are tested here.</li>
        <li>bps: the average move towards the signal over its strongest fifth. Buying and selling at market costs the spread, {spread.toFixed(3)} bps here, plus Binance&rsquo;s fee both ways. A smaller number is not a tradable edge at market.</li>
        <li>This is one short session, so treat it as an idea to test on other days, not as proof.</li>
      </ul>
    </section>
  );
}
