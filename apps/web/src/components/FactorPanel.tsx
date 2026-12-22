"use client";
import { useState, useTransition } from "react";
import { chartFactors } from "@/app/actions";
import type { Factors } from "@/lib/charts";
import { num, pct01 } from "@/lib/format";
import { LinePlot, Snapshot } from "./Plots";
import { ErrorNote, Kpi } from "./ui";

const example = Array.from({ length: 65 }, (_,i) =>
  Array.from({ length: 10 }, (_,j) => [
    new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10), "Demo"+j,
    Math.cos(i/3+j).toFixed(4), (100 + 3*Math.sin(i/3+j) + Math.cos(i*j)).toFixed(4),
  ].join(",")).join("\n")).join("\n");

export function FactorPanel() {
  const [raw,setRaw] = useState("");
  const [cost,setCost] = useState("5");
  const [pending,start] = useTransition();
  const [error,setError] = useState("");
  const [data,setData] = useState<Factors | null>(null);
  const labels = data?.points.map(p => p.label) ?? [];
  const reset = () => { setData(null); setError(""); };
  return <div className="space-y-5">
    <fieldset className="panel min-w-0 space-y-3" disabled={pending}>
      <h2 className="panel-title">Did higher scores precede higher returns?</h2>
      <label className="field">Date, symbol, score, executable price
        <textarea className="input num" rows={5} maxLength={2000000} value={raw} onChange={e => { reset(); setRaw(e.target.value); }} placeholder="2025-01-02,ABC,0.81,102.25" />
      </label>
      <p className="hint">Use at least 22 session dates and the same five or more symbols each day, up to 30,000 rows. Each score must be known before its price. Include delisted names where applicable. A surviving universe can bias results.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="field">One-way cost (bps)<input className="input num" type="number" min={0} step="any" value={cost} onChange={e => { reset(); setCost(e.target.value); }} /></label>
        <button className="btn" onClick={() => {reset(); setRaw(example);}}>Load synthetic example</button>
        <button className="btn-primary" disabled={!raw.trim() || !cost} onClick={() => start(async () => {
          reset(); const r = await chartFactors(raw, Number(cost));
          if (r.ok) setData(r.data); else setError(r.error);
        })}>{pending ? "Testing…" : "Test factor"}</button>
        {raw === example && <span className="text-caution">Synthetic data</span>}
      </div>
    </fieldset>
    {error && <ErrorNote>{error}</ErrorNote>}
    {data && <section className="panel space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Next-session IC" value={num(data.decay[0].ic,3)} note="Mean daily Pearson correlation" />
        <Kpi label="Next-session rank IC" value={num(data.decay[0].rank,3)} note={data.assets+" assets per session"} />
        <Kpi label="Mean net long–short spread" value={pct01(data.net,3)} note={data.valid+" dates with five groups"} />
      </div>
      <p className="hint">IC measures the relationship between today’s score and later returns. Rank IC compares the ordering. Positive values favor higher scores. Overlapping horizons share observations and can exaggerate confidence.</p>
      <div className="grid gap-5 lg:grid-cols-2">
        <LinePlot title="Daily rank IC" labels={labels} values={data.points.map(p => p.rank)} />
        <LinePlot title="Rank IC · 20 valid dates" labels={labels} values={data.points.map(p => p.rolling)} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Horizon</th><th className="text-right">Dates</th><th className="text-right">IC</th><th className="text-right">Rank IC</th></tr></thead>
          <tbody>{data.decay.map(d => <tr key={d.horizon}><td>{d.horizon} sessions</td><td className="num">{d.n}</td><td className="num">{num(d.ic,3)}</td><td className="num">{num(d.rank,3)}</td></tr>)}</tbody>
        </table></div>
        <LinePlot title="Mean next-session return by score" labels={["Low","Q2","Q3","Q4","High"]} values={data.groups} percent hint="Look for a steady increase across groups. A single exceptional group may reflect outliers." />
        <LinePlot title="Long high, short low · after costs" labels={labels} values={data.points.map(p => p.spread)} percent />
        <LinePlot title="Gross weight traded" labels={labels} values={data.points.map(p => p.turnover)} percent />
      </div>
      <p className="hint">Each leg has unit exposure. Costs apply to changes in target weights including opening both legs. Ties use average rank. Dates missing a group are skipped. This diagnostic excludes borrow, drift, impact and final liquidation.</p>
      <Snapshot name="factor-results" data={{ data, costBps: Number(cost), csv:raw }} />
    </section>}
  </div>;
}
