"use client";

import { FactorPanel } from "./FactorPanel";
import Link from "next/link";
import { useState, useTransition } from "react";
import { chartDepth, chartIV, chartPerformance, chartRegime, marketCoverage } from "@/app/actions";
import type { Depth, PerformanceChart, RegimeChart, Surface } from "@/lib/charts";
import type { LakeSeries } from "@/lib/engine";
import { cash, currencyFor, type Currency, type DeskSource } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { Empty, ErrorNote, Kpi } from "./ui";
import { LinePlot, Matrix, Snapshot } from "./Plots";
import { useOutput } from "./Output";

const example = [
  "7,90,27","7,95,24","7,100,20","7,105,21","7,110,23",
  "14,90,25","14,95,22","14,100,27","14,105,20","14,110,22",
  "30,90,24","30,95,21","30,100,19","30,105,20","30,110,21",
  "60,90,23","60,95,21","60,100,20","60,105,20","60,110,21",
].join("\n");
const ladder = "100,120,100.05,75\n99.95,200,100.10,52\n99.90,340,100.15,92\n99.85,80,100.20,137\n99.80,30,100.25,115";
const views = ["Performance", "Factors", "Market regime", "IV surface", "Order book"] as const;
type Mode = typeof views[number];

export function Diagnostics({ data, currency }: { data: PerformanceChart; currency: Currency }) {
  const { points, histogram, months } = data;
  const labels = points.map(p => p.label);
  const years = [...new Set(Object.keys(months).map(m => m.slice(0,4)))].sort();
  const highest = Math.max(...histogram.map(h => h.count));
  return <div className="min-w-0 space-y-5">
    <p className="hint">{data.start} to {labels.at(-1)} · {data.days} days including flat days · Charts show the last {labels.length} days. {data.skipped > 0 && `${data.skipped} lines skipped, including headers.`}</p>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi label="Net after costs" value={cash(currency,data.net)} note={`${cash(currency,data.cost)} extra costs`} />
      <Kpi label="Max daily drawdown" value={pct01(data.worst)} note="Based on closing equity" />
      <Kpi label="Daily VaR · 95%" value={pct01(data.var,2)} note="Historical loss threshold" />
      <Kpi label="Expected shortfall" value={pct01(data.es,2)} note="Average loss in the lower tail" />
    </div>
    <p className="hint">VaR and shortfall use daily returns on starting capital. With fewer than 100 days the worst 5% can be just a handful of observations.</p>
    <div className="grid gap-5 lg:grid-cols-2">
      <LinePlot title={"Cumulative P&L · "+currency} labels={labels} values={points.map(p => p.equity)} hint="Look for long flat stretches or gains concentrated in a few days." />
      <LinePlot title="Underwater curve" percent labels={labels} values={points.map(p => p.drawdown)} hint="Depth measures loss from the prior peak. Width shows how long recovery took." />
      <LinePlot title="Rolling return" percent labels={labels} values={points.map(p => p.rolling)} hint="A fall below zero means the most recent window lost money after costs." />
      <LinePlot title="Rolling volatility · annualized" percent labels={labels} values={points.map(p => p.volatility)} hint="Higher variability can make a formerly comfortable position too large." />
      <LinePlot title="Rolling Sharpe · annualized" labels={labels} values={points.map(p => p.sharpe)} hint="A short window is noisy. Look for persistent changes across several windows." />
      <div><h3 className="font-medium">Daily return distribution</h3>
        <div className="mt-3 flex h-32 items-end gap-0.5 border-b border-line">{histogram.map(h =>
          <div key={h.low} className={`flex-1 ${h.high <= 0 ? "bg-loss/70" : h.low >= 0 ? "bg-gain/70" : "bg-dim"}`}
            style={{ height: pct01(h.count/highest,3) }} title={`${pct01(h.low,2)} to ${pct01(h.high,2)} · ${h.count} days`} />)}</div>
        <div className="num flex justify-between text-xs text-mute"><span>{pct01(histogram[0].low,2)}</span><span>{pct01(histogram.at(-1)?.high,2)}</span></div>
        <p className="hint mt-2">The left tail shows unusually bad days. Tall bars mean more observations in that range.</p>
      </div>
    </div>
    <h3 className="font-semibold">Monthly returns · fixed capital</h3>
    <div className="table-wrap"><table className="table"><thead><tr><th>Year</th>{["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].map(m => <th key={m}>{m}</th>)}</tr></thead>
      <tbody>{years.map(y => <tr key={y}><td>{y}</td>{Array.from({length:12}, (_, i) => {
        const v = months[y+"-"+String(i+1).padStart(2,"0")];
        return <td key={i} className="num" style={v ? { backgroundColor: `rgba(${v > 0 ? "34,197,94" : "239,68,68"},${Math.min(.55,.09+Math.abs(v)*6)})` } : {}}>{v == null ? "—" : pct01(v,2)}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <p className="hint">First and last months may be partial. A missing month has no calendar coverage. Darker cells indicate smaller moves.</p>
  </div>;
}

function RegimeView({ data }: { data: RegimeChart }) {
  const { latest, points } = data;
  const labels = points.map(p => p.label);
  return <div className="space-y-5">
    <div className="grid gap-3 sm:grid-cols-3">
      <Kpi label="Last observed regime" value={latest.regime} note={latest.label} />
      <Kpi label="Directional efficiency" value={pct01(latest.efficiency)} note={`Net change ${pct01(latest.change)}`} />
      <Kpi label="Realized volatility" value={pct01(latest.volatility)} note="Annualized close to close" />
    </div>
    <LinePlot title="Session close" labels={labels} values={points.map(p => p.price)} />
    <div className="flex h-6 overflow-hidden rounded">{points.map(p => <div key={p.label} className={`flex-1 ${p.regime === "Range" ? "bg-dim" : p.regime === "Mixed" ? "bg-line-strong" : p.regime === "Uptrend" ? "bg-gain" : "bg-loss"}`} title={p.label+" · "+p.regime} />)}</div>
    <p className="hint">Green indicates an uptrend, red a downtrend, light gray a range and dark gray mixed conditions. The last session may be incomplete.</p>
    <div className="grid gap-5 md:grid-cols-2">
      <LinePlot title="Directional efficiency" percent labels={labels} values={points.map(p => p.efficiency)} />
      <LinePlot title="Annualized volatility" percent labels={labels} values={points.map(p => p.volatility)} />
    </div>
    <p className="hint">Efficiency divides absolute net log movement by total absolute log movement. At most 20% is called range and at least 50% is called trending. These thresholds are exploratory. High volatility can occur in either state. Test any rule on later sessions before using it to choose a strategy.</p>
  </div>;
}

function DepthView({ data }: { data: Depth }) {
  const max = Math.max(data.bids.at(-1)!.cumulative, data.asks.at(-1)!.cumulative);
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">
      <Kpi label="Displayed imbalance" value={pct01(data.imbalance)} note="Positive means more bid size" />
      <Kpi label="Inside spread" value={num(data.spread,4)} />
      <Kpi label="Top-level microprice" value={num(data.microprice,4)} note="Midpoint weighted by opposite size" />
    </div>
    <div className="table-wrap"><table className="table"><thead><tr>{["Cumulative bids","Bid size","Bid","Ask","Ask size","Cumulative asks"].map(k => <th key={k}>{k}</th>)}</tr></thead>
      <tbody>{data.bids.map((b,i) => {
        const a=data.asks[i];
        return <tr key={i}>
          <td className="num" style={{background:`linear-gradient(to left,#22c55e42 ${pct01(b.cumulative/max)},transparent 0)`}}>{b.cumulative}</td>
          <td className="num">{b.qty}</td><td className="num">{b.price}</td><td className="num">{a.price}</td><td className="num">{a.qty}</td>
          <td className="num" style={{background:`linear-gradient(to right,#ef444442 ${pct01(a.cumulative/max)},transparent 0)`}}>{a.cumulative}</td></tr>;
      })}</tbody></table></div>
    <p className="hint">This snapshot shows displayed liquidity. Orders can cancel. Testing for replenishment requires sequenced depth updates and trades at the same price. A few levels cannot prove an iceberg or identify hidden size.</p>
  </div>;
}

export function ResearchCharts({ sources }: { sources: DeskSource[] }) {
  const [mode, setMode] = useState<Mode>("Performance");
  const [pending,start] = useTransition();
  const [error,setError] = useState("");
  const [series,setSeries] = useState<LakeSeries[]>([]);
  const [raw,setRaw] = useState("");
  const [result,setResult] = useState<{ input: unknown; data: PerformanceChart | RegimeChart | Surface | Depth } | null>(null);
  const [id,setId] = useState(sources[0]?.id ?? "");
  const source = sources.find(s => s.id === id);
  const { log } = useOutput();
  function reset() { setResult(null); setError(""); }
  function choose(m: Mode) {
    reset(); setMode(m); setRaw("");
    if (m === "Market regime") start(async () => {
      const r = await marketCoverage();
      if (!r.ok) return setError(r.error);
      setSeries(r.data);
    });
  }
  function generate(form: FormData) {
    reset();
    start(async () => {
      const n = (k: string) => Number(form.get(k));
      const input = { mode, ...Object.fromEntries(form), strategy: mode === "Performance" ? source?.name : undefined, annual: mode === "Performance" ? source?.daysPerYear : mode === "Market regime" ? n("annual") : undefined,
        series: mode === "Market regime" ? series[n("series")] : undefined, raw: raw || undefined };
      const r = mode === "Performance" ? await chartPerformance({ strategyId: id, capital: n("capital"), window:n("window"), annual:252, extra:n("extra") })
        : mode === "Market regime" ? await chartRegime({ ...series[n("series")], start: String(form.get("start")), end: String(form.get("end")), window:n("window"), days_per_year:n("annual") })
        : mode === "IV surface" ? await chartIV(raw) : await chartDepth(raw);
      if (!r.ok) return setError(r.error);
      setResult({ data:r.data, input });
      log("Research charts · " + mode);
    });
  }
  const d = result?.data;
  const demo = mode === "IV surface" ? example : ladder;
  const ready = mode === "Performance" ? !!source : mode !== "Market regime" || series.length > 0;
  return <div className="space-y-5">
    <div className="flex flex-wrap gap-1">{views.map(m => <button key={m} disabled={pending} aria-pressed={mode === m} className={m === mode ? "btn" : "btn-ghost"} onClick={() => choose(m)}>{m}</button>)}</div>
    {mode === "Factors" ? <FactorPanel /> : <form key={mode} onChange={reset} onSubmit={e => {e.preventDefault(); generate(new FormData(e.currentTarget));}}>
      <fieldset disabled={pending} className="panel flex min-w-0 flex-wrap items-end gap-4">
        {mode === "Performance" && (source ? <>
          <label className="field grow">Saved backtest<select name="strategyId" value={id} className="input" onChange={e => setId(e.target.value)}>
            {sources.map(s => <option key={s.id} value={s.id}>{s.name} · {currencyFor(s.market)}</option>)}</select></label>
          <label className="field">Starting capital<input className="input num" required min=".01" step="any" name="capital" type="number" /></label>
          <label className="field">Extra cost per trade<input className="input num" required min="0" step="any" defaultValue="0" name="extra" type="number" /></label>
        </> : <Empty title="No saved backtest yet" action={<Link href="/app/lab" className="btn">Open Performance</Link>}>Import a closed trade list. You can try the IV surface and order book examples without data.</Empty>)}
        {mode === "Market regime" && (series.length ? <>
          <label className="field grow">Market data<select name="series" className="input">{series.map((s,i) => <option value={i} key={i}>{s.market} / {s.symbol} / {s.timeframe}</option>)}</select></label>
          <label className="field">From UTC<input className="input" type="date" name="start" required /></label>
          <label className="field">Until UTC (exclusive)<input className="input" type="date" name="end" required /></label>
          <label className="field">Sessions per year<select className="input" name="annual"><option>252</option><option>365</option></select></label>
        </> : <p className="hint">{pending ? "Reading coverage…" : <>No series loaded. <Link className="underline" href="/app/data">Import OHLCV bars in Data.</Link></>}</p>)}
        {ready && (mode === "Performance" || mode === "Market regime") && <label className="field">Rolling days<input name="window" className="input num w-28" required type="number" min="5" max="252" defaultValue="20" /></label>}
        {(mode === "IV surface" || mode === "Order book") && <>
          <label className="field basis-full">{mode === "IV surface" ? "Days to expiry, strike, annual IV (%)" : "Bid price, bid size, ask price, ask size"}
            <textarea required maxLength={200000} className="input num" rows={5} value={raw} onChange={e => setRaw(e.target.value)} placeholder="Paste numeric rows without a header" />
            <span className="hint">{mode === "IV surface" ? "Use one underlying, option side and snapshot. Enter 20 for 20%." : "Start with the inside market and move outwards. Up to 50 levels."}</span>
          </label>
          <button className="btn" type="button" onClick={() => { reset(); setRaw(demo); }}>Load synthetic example</button>
          {raw === demo && <span className="text-caution">Synthetic data</span>}
        </>}
        {ready && <button className="btn-primary">{pending ? "Computing…" : "Generate charts"}</button>}
      </fieldset>
    </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {d && <section className="panel min-w-0 space-y-4">
      {"histogram" in d ? <Diagnostics data={d} currency={currencyFor(source!.market)} /> : "latest" in d ? <RegimeView data={d} /> :
      "flags" in d ? <>
        <Matrix title="Implied volatility" grid={d} xName="Strike" yName="Days" unit="%" />
        <h3 className="font-semibold">Local changes worth checking</h3>
        <p className="hint">A flag means IV differs by at least two volatility points from the straight line between its neighboring strikes. Check bid/ask width, stale quotes, events and liquidity before interpreting it as mispricing.</p>
        {d.flags.length ? d.flags.map(f => <p className="num text-sm" key={f.days+"-"+f.strike}>{f.days} days · strike {f.strike} · {f.iv}% IV · {num(f.offset)} points from neighbors</p>) : <p className="hint">No qualifying deviations among complete triples.</p>}
      </> : <DepthView data={d} />}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
        <span className="hint">Input fingerprint · {("version" in d ? d.version.sha256 : d.fingerprint.data.sha256).slice(0,16)}</span>
        <Snapshot data={result} name="research-chart" />
      </div>
    </section>}
  </div>;
}
