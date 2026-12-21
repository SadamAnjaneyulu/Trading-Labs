"use client";

import { CandlestickSeries, createChart, HistogramSeries, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import {
  CRYPTO_MARKETS, CRYPTO_TIMEFRAMES, historyUrl, mergeCandles, parseHistory, parseStream, priceDecimals, streamUrl, type Candle, type CryptoMarket,
} from "@/lib/binance";
import { ErrorNote } from "./ui";

const POPULAR = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT"];
const QUIET_MS = 60_000;      // reconnect when a stream goes silent this long
type Status = "connecting" | "live" | "reconnecting";
type View = { market: CryptoMarket; symbol: string; tf: string };

async function fetchBars(v: View, signal: AbortSignal, before?: number): Promise<Candle[]> {
  let res: Response;
  try {
    res = await fetch(historyUrl(v.market, v.symbol, v.tf, before), { signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error("Binance could not be reached from this browser. Check your connection, or whether your network blocks Binance.");
  }
  if (res.status === 400) throw new Error(`Binance has no ${CRYPTO_MARKETS[v.market].label.toLowerCase()} pair called ${v.symbol}.`);
  if (res.status === 429 || res.status === 418) throw new Error("Binance's request limit was reached. Wait a minute and try again.");
  if (res.status === 451) throw new Error("Binance does not serve this market in your location.");
  if (!res.ok) throw new Error(`Binance answered with HTTP ${res.status}.`);
  return parseHistory(await res.json());
}

export function CryptoChart() {
  const [view, setView] = useState<View>({ market: "binance", symbol: "BTCUSDT", tf: "5m" });
  const [typed, setTyped] = useState("BTCUSDT");
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Candle | null>(null);
  const [hover, setHover] = useState<Candle | null>(null);
  const [recent, setRecent] = useState<Candle[]>([]);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!box.current) return;
    const css = getComputedStyle(document.documentElement);
    const color = (n: string) => css.getPropertyValue(`--color-${n}`).trim();
    const chart: IChartApi = createChart(box.current, {
      autoSize: true,
      layout: { background: { color: color("panel") }, textColor: color("dim"), fontFamily: css.getPropertyValue("--font-mono").trim() || "monospace", fontSize: 11 },
      grid: { vertLines: { color: color("line-soft") }, horzLines: { color: color("line-soft") } },
      rightPriceScale: { borderColor: color("line") },
      timeScale: { borderColor: color("line"), timeVisible: view.tf !== "1d", rightOffset: 4 },
    });
    // Rising bars are hollow and falling bars are filled: green and red are kept for P&L on this desk.
    const price: ISeriesApi<"Candlestick"> = chart.addSeries(CandlestickSeries, {
      upColor: color("panel"), downColor: color("mute"), borderUpColor: color("text"), borderDownColor: color("mute"),
      wickUpColor: color("text"), wickDownColor: color("mute"),
    });
    const volume: ISeriesApi<"Histogram"> = chart.addSeries(HistogramSeries, { priceScaleId: "", priceFormat: { type: "volume" }, color: color("line-strong"), lastValueVisible: false, priceLineVisible: false });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    price.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });

    const stop = new AbortController();
    let bars: Candle[] = [], ws: WebSocket | null = null, heard = 0, tries = 0, older = false, start = false, formatted = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const at = (c: Candle) => ({ ...c, time: c.time as UTCTimestamp });
    const bar = (c: Candle) => ({ time: c.time as UTCTimestamp, value: c.volume });

    const draw = (next: Candle[]) => {
      bars = mergeCandles(bars, next);
      if (!bars.length) return;
      if (!formatted) {
        const d = priceDecimals(bars[bars.length - 1].close);
        price.applyOptions({ priceFormat: { type: "price", precision: d, minMove: 1 / 10 ** d } });
        formatted = true;
      }
      price.setData(bars.map(at));
      volume.setData(bars.map(bar));
      setLast(bars[bars.length - 1]);
      setRecent(bars.slice(-20).reverse());
    };
    const load = async () => {
      try {
        const next = await fetchBars(view, stop.signal);
        if (stop.signal.aborted) return;
        // After a long disconnect the new page may not reach the old bars; start over rather than show a false gap.
        if (bars.length && next.length && next[0].time > bars[bars.length - 1].time) bars = [];
        draw(next);
        setError(null);
      } catch (e) {
        if (!stop.signal.aborted) setError((e as Error).message);
      }
    };
    const connect = () => {
      heard = Date.now();
      const socket = (ws = new WebSocket(streamUrl(view.market, view.symbol, view.tf)));
      socket.onopen = () => void load();       // also fills whatever was missed while disconnected
      socket.onmessage = (m) => {
        const c = parseStream(String(m.data), view.symbol, view.tf);
        if (!c || ws !== socket) return;
        heard = Date.now();
        tries = 0;
        setStatus("live");
        const newest = bars[bars.length - 1];
        if (!newest || c.time < newest.time) return;
        const opened = c.time > newest.time;
        bars = opened ? [...bars, c] : [...bars.slice(0, -1), c];
        price.update(at(c));
        volume.update(bar(c));
        setLast(c);
        if (opened) setRecent(bars.slice(-20).reverse());
      };
      socket.onclose = () => {
        if (stop.signal.aborted || ws !== socket) return;
        setStatus("reconnecting");
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** tries++));
      };
    };
    const watch = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN && Date.now() - heard > QUIET_MS) {
        setStatus("reconnecting");
        ws.close();
      }
    }, 5000);

    setStatus("connecting");
    setError(null);
    setLast(null);
    setHover(null);
    setRecent([]);
    void load();                                // history shows even if the live connection is blocked
    connect();

    chart.subscribeCrosshairMove((p) => {
      const t = p.time as number | undefined;
      setHover(t == null ? null : bars.find((c) => c.time === t) ?? null);
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(async (r) => {
      if (!r || r.from > 50 || older || start || !bars.length) return;
      older = true;
      try {
        const page = await fetchBars(view, stop.signal, bars[0].time);
        if (stop.signal.aborted) return;
        if (page.length) draw(page);
        else start = true;
      } catch (e) {
        if (!stop.signal.aborted) { start = true; setError((e as Error).message); }
      } finally {
        older = false;
      }
    });

    return () => {
      stop.abort();
      clearInterval(watch);
      clearTimeout(retry);
      ws?.close();
      chart.remove();
    };
  }, [view]);

  const shown = hover ?? last;
  const d = last ? priceDecimals(last.close) : 2;
  const f = (x: number) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const when = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
  const pick = (symbol: string) => {
    const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    if (!s) return;
    setTyped(s);
    if (s !== view.symbol) setView({ ...view, symbol: s });
  };

  return (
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
        <div role="group" aria-label="Bar length" className="flex flex-wrap gap-1">
          {CRYPTO_TIMEFRAMES.map((t) => (
            <button key={t} type="button" aria-pressed={view.tf === t} className={view.tf === t ? "btn px-2.5" : "btn-ghost px-2.5"} onClick={() => setView({ ...view, tf: t })}>{t}</button>
          ))}
        </div>
        <p role="status" className={`ml-auto inline-flex items-center gap-1.5 text-[13px] ${status === "reconnecting" ? "text-caution" : "text-dim"}`}>
          <span aria-hidden className={`size-1.5 rounded-full ${status === "live" ? "bg-text" : status === "reconnecting" ? "bg-caution" : "bg-mute"}`} />
          {status === "live" ? "Live" : status === "reconnecting" ? "Reconnecting" : "Connecting"}
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <p className="num min-h-5 text-[13px] text-dim">
        {shown && <><span className="text-text">{view.symbol} {f(shown.close)}</span> · {when(shown.time)} UTC · O {f(shown.open)} H {f(shown.high)} L {f(shown.low)} C {f(shown.close)} · Vol {shown.volume.toLocaleString("en-US", { maximumFractionDigits: 2 })}</>}
      </p>
      <div ref={box} role="img" aria-label={`${view.symbol} ${view.tf} candles. The latest bars are in the table below.`} className="h-[min(60vh,560px)] min-h-80 w-full" />
      <p className="hint">
        Times are UTC. Hollow bars closed up, filled bars closed down. Scroll left for older bars. To backtest this series, ask the agent for
        market <span className="num">{view.market}</span>, symbol <span className="num">{view.symbol}</span>, timeframe <span className="num">{view.tf}</span>.
      </p>
      <details>
        <summary className="cursor-pointer text-[13px] text-dim">Latest 20 bars</summary>
        <div className="table-scroll mt-2 max-h-72 overflow-auto rounded border border-line">
          <table className="table">
            <thead><tr><th>Time (UTC)</th>{["Open", "High", "Low", "Close", "Volume"].map((h) => <th key={h} className="text-right">{h}</th>)}</tr></thead>
            <tbody>
              {recent.map((r) => (r.time === last?.time ? last : r)).map((c) => (
                <tr key={c.time}><td className="text-dim">{when(c.time)}</td>{[c.open, c.high, c.low, c.close].map((x, i) => <td key={i} className="num">{f(x)}</td>)}<td className="num">{c.volume.toLocaleString("en-US", { maximumFractionDigits: 2 })}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="hint">Market data from Binance. Charts by <a className="underline" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView</a> Lightweight Charts.</p>
    </section>
  );
}
