"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { compareProp } from "@/app/actions";
import { currencyFor, type DeskSource } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { ErrorNote, GateBadge } from "./ui";
import { LinePlot, Snapshot } from "./Plots";
import type { GateVerdict } from "@/lib/gates";
import type { Comparison } from "@/lib/charts";

const examples = [
  { id: "ftmo1", name: "FTMO 2-Step Standard · Phase 1" }, { id: "ftmo2", name: "FTMO 2-Step Standard · Phase 2" },
  { id: "five1", name: "The5ers High Stakes New · Phase 1" }, { id: "five2", name: "The5ers High Stakes New · Phase 2" },
];

export function PropCompare({ sources, rules, gates }: {
  sources: DeskSource[]; rules: { id: string; name: string }[]; gates: Record<string, GateVerdict>;
}) {
  const [pending,start] = useTransition();
  const [result,setResult] = useState<Awaited<ReturnType<typeof compareProp>> | null>(null);
  const eligible = sources.filter(s => currencyFor(s.market) === "USD" && s.daysPerYear === 252);
  function run(form: FormData) {
    setResult(null);
    const choices = form.getAll("choice").map(id => ({ id:String(id), units:Number(form.get("units"+id)) }));
    start(async () => setResult(await compareProp({ choices, plans:form.getAll("plan").map(String),
      cutoff:String(form.get("cutoff")), horizon:Number(form.get("horizon")), block:Number(form.get("block")), size:Number(form.get("size")) })));
  }
  const lookup = (id:string) => eligible.find(s => s.id === id)?.name ?? id;
  return <div className="space-y-5">
    <form onChange={() => setResult(null)} onSubmit={e => { e.preventDefault(); run(new FormData(e.currentTarget)); }}>
      <fieldset className="panel min-w-0 space-y-4" disabled={pending}>
        <h2 className="panel-title">Which strategy reaches the target in time?</h2>
        <p className="hint">Select up to eight USD backtests on the 252-day calendar. Units multiply the imported size. Each strategy runs independently over the shared dates.</p>
        {eligible.length ? <div className="table-wrap max-h-72 overflow-auto"><table className="table">
          <thead><tr><th>Strategy</th><th>Stage</th><th>Validation</th><th>Units</th></tr></thead>
          <tbody>{eligible.map(s => <tr key={s.id}>
            <td><label className="flex items-center gap-2"><input name="choice" type="checkbox" value={s.id} />{s.name}</label></td>
            <td>{s.stage}</td><td><GateBadge v={gates[s.id]} /></td><td><input aria-label={"Units for "+s.name} name={"units"+s.id} type="number" min={1} max={1000} className="input num max-w-24" defaultValue={1} /></td>
          </tr>)}</tbody></table></div> : <p>Save a USD backtest in <Link className="underline" href="/app/lab">Import trades</Link> to start.</p>}
        <h3 className="font-medium">Evaluation rules · choose up to four</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {[...rules, ...examples].map((r,i) => <label key={r.id} className="flex items-center gap-2">
            <input type="checkbox" name="plan" value={r.id} />{r.name}<span className="hint">{i < rules.length ? "Saved" : "Example"}</span></label>)}
        </div>
        <p className="hint">Examples approximate separate phases using closed daily P&amp;L. Target 10% then 5%, static loss 10%, daily loss 5%.
          {" "}<a href="https://ftmo.com/en/trading-objectives/" className="underline" target="_blank" rel="noreferrer">FTMO</a> requires four trading days.
          {" "}<a href="https://the5ers.com/high-stakes/" className="underline" target="_blank" rel="noreferrer">The5ers</a> requires three days earning at least 0.5% each.
          Open equity, reset times, activity rules and eligibility can change outcomes. These programs are separate from US futures rules.
          Save your own USD terms in <Link className="underline" href="/app/funded">Prop sim</Link> and verify them with the firm.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="field">Example size (USD)<input className="input num" name="size" type="number" defaultValue={100000} min={1} required /></label>
          <label className="field">First test day<input className="input" name="cutoff" type="date" required /></label>
          <label className="field">Deadline in days<input className="input num" name="horizon" type="number" defaultValue={30} min={1} max={90} required /></label>
          <label className="field">Resampling block<select name="block" className="input" defaultValue={5}><option value={1}>1 day</option><option value={5}>5 days</option><option value={10}>10 days</option></select></label>
        </div>
        <button className="btn-primary" disabled={!eligible.length}>{pending ? "Simulating…" : "Compare pass probabilities"}</button>
      </fieldset>
    </form>
    {result && !result.ok && <ErrorNote>{result.error}</ErrorNote>}
    {result?.ok && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>{result.data.start} to {result.data.end} · {result.data.days} shared days · {result.data.n} trials per pair</p>
        <Snapshot data={result.data} name="prop-comparison" />
      </div>
      <p className="hint">Sorted by the lower 95% Wilson bound. The interval measures simulation error only. Median time includes successful attempts only. Testing many candidates can inflate the winning estimate. Use fresh evidence to validate it.</p>
      {result.data.runs.map((group,i) => <section className="panel space-y-4" key={i}>
        <h3 className="font-semibold">{group.name} · by day {group.horizon} · USD {result.data.plans[i].rules.size.toLocaleString("en-US")}</h3>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Strategy</th><th>Units</th><th>Active days</th><th>Pass</th><th>95% interval</th><th>Breach</th><th>Median days</th></tr></thead>
          <tbody>{group.rows.map(r => <tr key={r.name}>
            <td><Link href={"/app/strategies/"+r.name}>{lookup(r.name)}</Link></td><td className="num">{r.units}</td><td className="num">{r.active}</td>
            <td className="num" style={{background:`linear-gradient(to right,color-mix(in srgb,var(--color-gain) 20%,transparent) ${pct01(r.probability)},transparent 0)`}}>{pct01(r.probability)}</td>
            <td className="num">{pct01(r.low)} – {pct01(r.high)}</td><td className="num text-loss">{pct01(r.breach)}</td><td className="num">{num(r.median,1)}</td>
          </tr>)}</tbody></table></div>
        <PassCurve group={group} minDays={result.data.plans[i].rules.min_days} lookup={lookup} />
      </section>)}
    </>}
  </div>;
}

export function PassCurve({ group, minDays, lookup }: {
  group: Comparison["runs"][number]; minDays: number; lookup: (id: string) => string;
}) {
  const [selected, setSelected] = useState("");
  if (group.horizon < minDays) return <p className="hint">
    Passing by day {group.horizon} is impossible. This plan requires at least {minDays} qualifying days.
    Breach rates still cover the selected deadline. Increase the deadline to compare pass times.
  </p>;
  const row = group.rows.find(r => r.name === selected) ?? group.rows[0];
  return <>
    {group.rows.length > 1 && <label className="field">Strategy to inspect
      <select className="input" value={row.name} onChange={e => setSelected(e.target.value)}>
        {group.rows.map(r => <option key={r.name} value={r.name}>{lookup(r.name)}</option>)}
      </select>
    </label>}
    <LinePlot title={lookup(row.name)+" · cumulative pass probability"} percent
      labels={row.curve.map((_,j) => "Day "+(j+1))} values={row.curve}
      hint="Each point counts all attempts that passed by that day. The remaining attempts breached or had yet to pass." />
  </>;
}
