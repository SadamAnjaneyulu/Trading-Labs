"use client";

import { useAgentChat } from "./AgentChat";
import { MarketTape } from "./MarketTape";
import { FactorPanel } from "./FactorPanel";
import Link from "next/link";
import { useState, useTransition } from "react";
import { chartPerformance, chartRegime, marketCoverage } from "@/app/actions";
import type { PerformanceChart, RegimeChart } from "@/lib/charts";
import type { LakeSeries } from "@/lib/engine";
import { cash, currencyFor, type Currency, type DeskSource } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { Empty, ErrorNote, Kpi } from "./ui";
import { LinePlot, Snapshot } from "./Plots";
import { useOutput } from "./Output";
import { MarketMonitor } from "./live/MarketMonitor";

const views = ["Market monitor", "Performance", "Factors", "Market regime", "IV surface", "Order book"] as const;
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

export function ResearchCharts({ sources, agent, admin, initialKind, history }: { sources: DeskSource[]; agent: boolean; admin:boolean; initialKind?:string; history:boolean }) {
  const { setDockOpen } = useAgentChat();
  const [mode, setMode] = useState<Mode>(initialKind==="iv"?"IV surface":initialKind==="depth"?"Order book":"Market monitor");
  const [pending,start] = useTransition();
  const [error,setError] = useState("");
  const [series,setSeries] = useState<LakeSeries[]>([]);
  const [result,setResult] = useState<{ input: unknown; data: PerformanceChart | RegimeChart } | null>(null);
  const [id,setId] = useState(sources[0]?.id ?? "");
  const source = sources.find(s => s.id === id);
  const { log } = useOutput();
  function reset() { setResult(null); setError(""); }
  function choose(m: Mode) {
    reset(); setMode(m);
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
        series: mode === "Market regime" ? series[n("series")] : undefined };
      const r = mode === "Performance" ? await chartPerformance({ strategyId: id, capital: n("capital"), window:n("window"), annual:252, extra:n("extra") })
        : await chartRegime({ ...series[n("series")], start: String(form.get("start")), end: String(form.get("end")), window:n("window"), days_per_year:n("annual") });
      if (!r.ok) return setError(r.error);
      setResult({ data:r.data, input });
      log("Live market · " + mode);
    });
  }
  const d = result?.data;
  const ready = mode === "Performance" ? !!source : mode !== "Market regime" || series.length > 0;
  return <div className="space-y-5">
    <div className="flex flex-wrap gap-1 border-b border-line pb-3">{views.map(m => <button key={m} disabled={pending} aria-pressed={mode === m} className={m === mode ? "btn" : "btn-ghost"} onClick={() => choose(m)}>{m === "Market regime" ? "Regime history" : m === "IV surface" ? "Recorded IV" : m === "Order book" ? "Recorded book" : m}</button>)}
      {agent && <button className="btn ml-auto" onClick={() => setDockOpen(true)}>Ask the agent</button>}
    </div>
    {mode === "Market monitor" ? <MarketMonitor /> : mode === "Factors" ? <FactorPanel /> : mode === "IV surface" || mode === "Order book" ?
      <MarketTape key={mode} admin={admin} history={history} kind={mode === "IV surface" ? "iv" : "depth"} /> : <form key={mode} onChange={reset} onSubmit={e => {e.preventDefault(); generate(new FormData(e.currentTarget));}}>
      <fieldset disabled={pending} className="panel flex min-w-0 flex-wrap items-end gap-4">
        {mode === "Performance" && (source ? <>
          <label className="field grow">Saved backtest<select name="strategyId" value={id} className="input" onChange={e => setId(e.target.value)}>
            {sources.map(s => <option key={s.id} value={s.id}>{s.name} · {currencyFor(s.market)}</option>)}</select></label>
          <label className="field">Starting capital<input className="input num" required min=".01" step="any" name="capital" type="number" /></label>
          <label className="field">Extra cost per trade<input className="input num" required min="0" step="any" defaultValue="0" name="extra" type="number" /></label>
        </> : <Empty title="No saved backtest yet" action={<Link href="/app/lab" className="btn">Import trades</Link>}>Import a closed trade list. You can try the recorded IV and recorded book examples without data.</Empty>)}
        {mode === "Market regime" && (series.length ? <>
          <label className="field grow">Market data<select name="series" className="input">{series.map((s,i) => <option value={i} key={i}>{s.market} / {s.symbol} / {s.timeframe}</option>)}</select></label>
          <label className="field">From UTC<input className="input" type="date" name="start" required /></label>
          <label className="field">Until UTC (exclusive)<input className="input" type="date" name="end" required /></label>
          <label className="field">Sessions per year<select className="input" name="annual"><option>252</option><option>365</option></select></label>
        </> : <p className="hint">{pending ? "Reading coverage…" : <>No series loaded. <Link className="underline" href="/app/data">Import OHLCV bars in Data.</Link></>}</p>)}
        {ready && (mode === "Performance" || mode === "Market regime") && <label className="field">Rolling days<input name="window" className="input num w-28" required type="number" min="5" max="252" defaultValue="20" /></label>}
        {ready && <button className="btn-primary">{pending ? "Computing…" : "Generate charts"}</button>}
      </fieldset>
    </form>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {d && <section className="panel min-w-0 space-y-4">
      {"histogram" in d ? <Diagnostics data={d} currency={currencyFor(source!.market)} /> : <RegimeView data={d} />}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
        <span className="hint">Input fingerprint · {("version" in d ? d.version.sha256 : d.fingerprint.data.sha256).slice(0,16)}</span>
        <Snapshot data={result} name="research-chart" />
      </div>
    </section>}
  </div>;
}
