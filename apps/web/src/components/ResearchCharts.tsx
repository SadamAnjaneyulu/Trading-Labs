"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { chartPerformance, chartRegime, marketCoverage } from "@/app/actions";
import type { PerformanceChart, RegimeChart } from "@/lib/charts";
import type { LakeSeries } from "@/lib/engine";
import { cash, currencyFor, type Currency, type DeskSource } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { Empty, ErrorNote, Kpi } from "./ui";
import { LinePlot, Snapshot } from "./Plots";
import { useOutput } from "./Output";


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
      <LinePlot area title={"Profit and loss, "+currency} labels={labels} values={points.map(p => p.equity)} hint="Look for long flat stretches or gains concentrated in a few days." />
      <LinePlot title="Drawdown" percent area tone="second" labels={labels} values={points.map(p => p.drawdown)} hint="Depth measures loss from the prior peak. Width shows how long recovery took." />
      <LinePlot title="Rolling return" percent labels={labels} values={points.map(p => p.rolling)} hint="A fall below zero means the most recent window lost money after costs." />
      <LinePlot title="Rolling volatility · annualized" percent labels={labels} values={points.map(p => p.volatility)} hint="Higher variability can make a formerly comfortable position too large." />
      <LinePlot title="Rolling Sharpe · annualized" labels={labels} values={points.map(p => p.sharpe)} hint="A short window is noisy. Look for persistent changes across several windows." />
      <div className="min-w-0 space-y-2.5 rounded-[9px] border border-line bg-panel p-4" style={{ boxShadow: "var(--shadow-panel)" }}>
        <h3 className="text-[16px] font-bold tracking-[-0.01em] text-text">Daily return distribution</h3>
        <div className="mt-2 flex h-44 items-end gap-0.5 border-b border-line-strong pb-px">{histogram.map(h =>
          <div key={h.low} className={`flex-1 rounded-t-[2px] transition-opacity hover:opacity-100 ${h.high <= 0 ? "bg-loss/75" : h.low >= 0 ? "bg-gain/75" : "bg-dim/75"}`}
            style={{ height: pct01(h.count/highest,3) }} title={`${pct01(h.low,2)} to ${pct01(h.high,2)} · ${h.count} days`} />)}</div>
        <div className="num flex justify-between text-[12.5px] text-mute"><span>{pct01(histogram[0].low,2)}</span><span>{pct01(histogram.at(-1)?.high,2)}</span></div>
        <p className="hint text-[13px]">The left tail shows unusually bad days. Tall bars mean more observations in that range.</p>
      </div>
    </div>
    <h3 className="font-semibold">Monthly returns · fixed capital</h3>
    <div className="table-wrap"><table className="table"><thead><tr><th>Year</th>{["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].map(m => <th key={m} className="text-right">{m}</th>)}</tr></thead>
      <tbody>{years.map(y => <tr key={y}><td>{y}</td>{Array.from({length:12}, (_, i) => {
        const v = months[y+"-"+String(i+1).padStart(2,"0")];
        return <td key={i} className="num" style={v ? { backgroundColor: `color-mix(in srgb, var(--color-${v > 0 ? "gain" : "loss"}) ${Math.min(45, 8 + Math.abs(v) * 500).toFixed(0)}%, transparent)` } : {}}>{v == null ? "—" : pct01(v,2)}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <p className="hint">First and last months may be partial. A missing month has no calendar coverage. Stronger colour means a bigger move.</p>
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
    <div className="flex h-6 overflow-hidden rounded">{points.map(p => <div key={p.label} className={`flex-1 ${p.regime === "Range" ? "bg-text" : p.regime === "Mixed" ? "bg-line-strong" : p.regime === "Uptrend" ? "bg-gain" : "bg-loss"}`} title={p.label+" · "+p.regime} />)}</div>
    <p className="hint">Green is an uptrend, red a downtrend, grey mixed conditions, and the strongest shade (black on light, white on dark) a range. The last session may be incomplete.</p>
    <div className="grid gap-5 md:grid-cols-2">
      <LinePlot title="Directional efficiency" percent labels={labels} values={points.map(p => p.efficiency)} />
      <LinePlot title="Annualized volatility" percent labels={labels} values={points.map(p => p.volatility)} />
    </div>
    <p className="hint">Efficiency divides absolute net log movement by total absolute log movement. At most 20% is called range and at least 50% is called trending. These thresholds are exploratory. High volatility can occur in either state. Test any rule on later sessions before using it to choose a strategy.</p>
  </div>;
}

/** Runs one chart request at a time and shows its result with the numbers to download. */
function useCharts<T>() {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ input: unknown; data: T } | null>(null);
  const reset = () => { setResult(null); setError(""); };
  return { pending, start, error, setError, result, setResult, reset };
}

function Result({ fingerprint, data, children }: { fingerprint: string; data: unknown; children: React.ReactNode }) {
  return <section className="panel min-w-0 space-y-4">
    {children}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
      <span className="hint">Input fingerprint {fingerprint.slice(0, 16)}</span>
      <Snapshot data={data} name="research-chart" />
    </div>
  </section>;
}

const Rolling = () => <label className="field">Rolling days<input name="window" className="input num w-28" required type="number" min="5" max="252" defaultValue="20" /></label>;

/** Daily profit, drawdown and risk of one saved trade list. */
export function PerformanceCharts({ sources }: { sources: DeskSource[] }) {
  const { pending, start, error, setError, result, setResult, reset } = useCharts<PerformanceChart>();
  const [id, setId] = useState(sources[0]?.id ?? "");
  const source = sources.find((s) => s.id === id);
  const { log } = useOutput();
  if (!source) return <section className="panel"><Empty title="No saved trade list yet" action={<Link href="/app/lab" className="btn-primary">Import trades</Link>}>These charts read a trade list you saved to a strategy. A backtest the agent ran has its charts on its own page, under <Link className="underline" href="/app/runs">Runs</Link>.</Empty></section>;
  return <div className="space-y-5">
    <form onChange={reset} onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget), n = (k: string) => Number(form.get(k));
      reset();
      start(async () => {
        const r = await chartPerformance({ strategyId: id, capital: n("capital"), window: n("window"), annual: 252, extra: n("extra") });
        if (!r.ok) return setError(r.error);
        setResult({ data: r.data, input: { mode: "Performance", ...Object.fromEntries(form), strategy: source.name, annual: source.daysPerYear } });
        log(`Drew performance charts for ${source.name}`);
      });
    }}>
      <fieldset disabled={pending} className="panel flex min-w-0 flex-wrap items-end gap-4">
        <label className="field grow">Saved trade list<select name="strategyId" value={id} className="input" onChange={(e) => setId(e.target.value)}>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}, {currencyFor(s.market)}</option>)}</select></label>
        <label className="field">Starting capital<input className="input num" required min=".01" step="any" name="capital" type="number" /></label>
        <label className="field">Extra cost per trade<input className="input num" required min="0" step="any" defaultValue="0" name="extra" type="number" /></label>
        <Rolling />
        <button className="btn-primary">{pending ? "Computing" : "Draw the charts"}</button>
      </fieldset>
    </form>
    {error && <ErrorNote>{error}</ErrorNote>}
    {result && <Result data={result} fingerprint={result.data.version.sha256}><Diagnostics data={result.data} currency={currencyFor(source.market)} /></Result>}
  </div>;
}

/** Whether past days of a stored series trended or stayed in a range. */
export function RegimeHistory() {
  const { pending, start, error, setError, result, setResult, reset } = useCharts<RegimeChart>();
  const [series, setSeries] = useState<LakeSeries[] | null>(null);
  const { log } = useOutput();
  useEffect(() => {
    let live = true;
    marketCoverage().then((r) => { if (!live) return; setSeries(r.ok ? r.data : []); if (!r.ok) setError(r.error); })
      .catch(() => { if (live) { setSeries([]); setError("Could not read the stored series."); } });
    return () => { live = false; };
  }, [setError]);
  return <div className="space-y-5">
    <form onChange={reset} onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget), n = (k: string) => Number(form.get(k)), chosen = series![n("series")];
      reset();
      start(async () => {
        const r = await chartRegime({ ...chosen, start: String(form.get("start")), end: String(form.get("end")), window: n("window"), days_per_year: n("annual") });
        if (!r.ok) return setError(r.error);
        setResult({ data: r.data, input: { mode: "Market regime", ...Object.fromEntries(form), annual: n("annual"), series: chosen } });
        log(`Drew the trend or range history of ${chosen.symbol}`);
      });
    }}>
      <fieldset disabled={pending} className="flex min-w-0 flex-wrap items-end gap-4">
        {series?.length ? <>
          <label className="field grow">Stored prices<select name="series" className="input">{series.map((s, i) => <option value={i} key={i}>{s.symbol}, {s.timeframe}, {s.market}</option>)}</select></label>
          <label className="field">From (UTC)<input className="input" type="date" name="start" required /></label>
          <label className="field">Until (UTC, not included)<input className="input" type="date" name="end" required /></label>
          <label className="field">Sessions a year<select className="input" name="annual"><option>252</option><option>365</option></select></label>
          <Rolling />
          <button className="btn-primary">{pending ? "Computing" : "Draw the charts"}</button>
        </> : <p className="hint">{series ? <>No prices are stored yet. <Link className="underline" href="/app/data">Import them in Data.</Link></> : "Reading what is stored."}</p>}
      </fieldset>
    </form>
    {error && <ErrorNote>{error}</ErrorNote>}
    {result && <Result data={result} fingerprint={result.data.fingerprint.data.sha256}><RegimeView data={result.data} /></Result>}
  </div>;
}
