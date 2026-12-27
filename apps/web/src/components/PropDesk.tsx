"use client";

import { useState, useTransition } from "react";
import { monitorStrategy, sizePortfolio } from "@/app/actions";
import { stageName } from "@/lib/constants";
import { num, pct01 } from "@/lib/format";
import { cash, currencyFor, type Allocation, type DeskSource, type Monitor } from "@/lib/propDesk";
import { PropCompare } from "./PropCompare";
import type { GateVerdict } from "@/lib/gates";
import { FundedClient } from "./FundedClient";
import { useOutput } from "./Output";
import { Status, StrategyHealth } from "./StrategyHealth";
import { ErrorNote, Kpi } from "./ui";

type Props = { sources: DeskSource[]; ruleSets: { id: string; name: string; rules: unknown }[] };

export function PropDesk({ sources, ruleSets, gates }: Props & { gates?: Record<string, GateVerdict> }) {
  const { log } = useOutput();
  const [replay, setReplay] = useState(!sources.some(s => s.forwardSnapshot));
  const [cutoff, setCutoff] = useState("");
  const [checked, setChecked] = useState<Record<string, Monitor>>({});
  const [selected, setSelected] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const [compare, setCompare] = useState(false);
  const [portfolio, setPortfolio] = useState(false);
  const [filter, setFilter] = useState("");
  const active = sources.find(s => s.id === selected);
  const visible = sources.filter(s => [s.name, s.instrument, s.market].join(" ").toLowerCase().includes(filter.toLowerCase()));
  function reset() {
    setChecked({});
    setErr("");
    setSelected("");
  }
  function check(source: DeskSource) {
    setSelected(source.id);
    setErr("");
    start(async () => {
      const result = await monitorStrategy({ strategyId: source.id, cutoff: replay ? cutoff : null });
      if (!result.ok) {
        setChecked(previous => {
          const next = { ...previous };
          delete next[source.id];
          return next;
        });
        return setErr(result.error);
      }
      setChecked(previous => ({ ...previous, [source.id]: result.data }));
      log(`Prop desk · ${source.name} · ${replay ? "replay" : "forward"} · ${result.data.status} after ${result.data.observed} trades`);
    });
  }
  return (
    <div className="space-y-5">
      <div className="seg-group" role="group" aria-label="Prop desk view">
        <button type="button" className={`seg-btn ${!portfolio && !compare ? "seg-btn-on" : ""}`} aria-pressed={!portfolio && !compare} onClick={() => { setCompare(false); setPortfolio(false); }}>Strategy health</button>
        <button type="button" className={`seg-btn ${portfolio ? "seg-btn-on" : ""}`} aria-pressed={portfolio} onClick={() => { setCompare(false); setPortfolio(true); }}>Portfolio sizing</button>
        <button type="button" className={`seg-btn ${compare ? "seg-btn-on" : ""}`} aria-pressed={compare} onClick={() => { setCompare(true); setPortfolio(false); }}>Compare rules</button>
      </div>
      {compare && gates && <PropCompare sources={sources} rules={ruleSets} gates={gates} />}
      <div hidden={portfolio || compare} className="space-y-5">
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <div className="panel flex flex-wrap items-end gap-3 !p-4">
            <label className="field">Monitor
              <select className="input" value={replay ? "replay" : "forward"} onChange={e => { reset(); setReplay(e.target.value === "replay"); }}>
                <option value="forward">Saved forward exports</option><option value="replay">Historical replay</option>
              </select>
            </label>
            {replay && <label className="field">First replay day
              <input type="date" className="input" value={cutoff} onChange={e => { reset(); setCutoff(e.target.value); }} />
            </label>}
            <label className="field grow">Find strategy<input className="input" type="search" placeholder="Name, market or instrument" value={filter} onChange={e => setFilter(e.target.value)} /></label>
          </div>
          <p className="hint">{replay ? "Choose the first day to hold out. Calibration needs 100 earlier trades. Repeated replays are exploratory." :
            "Import the full paper or live trade list in Import trades. It must begin after the backtest ends. Checks run on demand."}</p>
          <div className="table-wrap max-h-80 overflow-auto">
            <table className="table">
              <thead><tr><th>Strategy</th><th className="hidden md:table-cell">Stage</th><th className="hidden md:table-cell">Data</th><th className="hidden md:table-cell">Health</th><th className="hidden text-right md:table-cell">Drawdown</th><th>Analysis</th></tr></thead>
              <tbody>{visible.map(s => {
                const m = checked[s.id];
                const f = s.forwardSnapshot;
                return <tr className={selected === s.id ? "bg-raise" : ""} key={s.id}>
                  <td><div className="max-w-40 whitespace-normal break-words font-medium md:max-w-none">{s.name}</div><div className="hint">{s.instrument || s.market} · {currencyFor(s.market)}</div>
                    <div className="hint md:hidden">{replay ? "Replay" : f ? `${f.mode} · ${f.source}` : "No export"} {m && <Status value={m.status} />}</div>
                  </td>
                  <td className="hidden md:table-cell">{stageName(s.stage)}</td>
                  <td className="hidden md:table-cell">{replay ? "Backtest" : f ? `${f.mode} · ${f.source} · ${f.count}` : "No export"}</td>
                  <td className="hidden md:table-cell">{m ? <Status value={m.status} /> : <span className="text-mute">Unchecked</span>}</td>
                  <td className="num hidden md:table-cell">{cash(currencyFor(s.market), m?.depth)}</td>
                  <td><button className="btn btn-sm" disabled={replay ? !cutoff : !f} onClick={() => check(s)}>
                    {pending && s.id === selected ? "Checking…" : m ? "Recheck" : "Check"}
                  </button></td>
                </tr>;
              })}</tbody>
            </table>
            {!visible.length && <p className="p-4 text-dim">No matching strategies.</p>}
          </div>
        </fieldset>
        {err && <ErrorNote>{err}</ErrorNote>}
        {active && !pending && checked[selected] && <StrategyHealth key={selected} source={active} data={checked[selected]} replay={replay} />}
      </div>
      <div hidden={!portfolio}><Portfolio sources={sources} ruleSets={ruleSets} /></div>
    </div>
  );
}

function Portfolio({ sources, ruleSets }: Props) {
  const { log } = useOutput();
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [budget, setBudget] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [result, setResult] = useState<Allocation | null>(null);
  const [simulate, setSimulate] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const chosen = sources.filter(s => weights[s.id] != null);
  const first = chosen[0];
  const currency = currencyFor(first?.market ?? "");
  const fmt = (v: number) => cash(currency, v);
  function reset() {
    setResult(null);
    setSimulate(false);
    setError("");
  }
  function size() {
    reset();
    start(async () => {
      const r = await sizePortfolio({ cutoff, budget: Number(budget), lists: chosen.map(s => ({ strategyId: s.id, weight: Number(weights[s.id]) })) });
      if (!r.ok) return setError(r.error);
      setResult(r.data);
      log(`Prop desk · ${chosen.length} strategies · estimated daily deviation ${fmt(r.data.volatility)} through ${r.data.end}`);
    });
  }
  return (
    <div className="space-y-5">
      <fieldset disabled={pending} className="panel min-w-0 space-y-4">
        <h2 className="panel-title">Risk allocation</h2>
        <p className="hint">Choose up to 10 backtests in one currency and calendar. Each unit repeats the size in the original trade list. Use one contract or lot per trade for contract or lot counts.</p>
        <div className="grid items-end gap-3 md:grid-cols-3">
          <label className="field">Add strategy
            <select className="input" value="" disabled={chosen.length >= 10} onChange={e => { reset(); setWeights({ ...weights, [e.target.value]: "1" }); }}>
              <option value="" disabled>Select a backtest</option>
              {sources.filter(s => weights[s.id] == null).map(s => (
                <option key={s.id} value={s.id} disabled={!!first && (currencyFor(s.market) !== currency || first.daysPerYear !== s.daysPerYear)}>
                  {s.name} · {currencyFor(s.market)} · {s.daysPerYear}
                </option>
              ))}
            </select>
          </label>
          <label className="field">Daily volatility budget {first && `(${currency})`}
            <input className="input num" type="number" min="0" step="any" value={budget} onChange={e => { reset(); setBudget(e.target.value); }} />
          </label>
          <label className="field">First simulation day
            <input className="input" type="date" value={cutoff} onChange={e => { reset(); setCutoff(e.target.value); }} />
          </label>
        </div>
        {first && <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Strategy</th><th>Weight</th>{["Target", "Daily SD / unit", "Units", "Budget used"].map(h => <th key={h} className="text-right">{h}</th>)}<th /></tr></thead>
            <tbody>{chosen.map((s, i) => {
              const row = result?.rows[i];
              return <tr key={s.id}>
                <td>{s.name}</td>
                <td><input className="input num max-w-24" aria-label={`Weight for ${s.name}`} type="number" min="0" max="100" step="any" value={weights[s.id]}
                  onChange={e => { reset(); setWeights({ ...weights, [s.id]: e.target.value }); }} /></td>
                <td className="num">{row ? pct01(row.share) : "—"}</td><td className="num">{row ? fmt(row.volatility) : "—"}</td>
                <td className={`num ${row?.units === 0 ? "text-caution" : ""}`}>{row?.units ?? "—"}</td><td className="num">{row ? fmt(row.used) : "—"}</td>
                <td><button className="btn-ghost btn-sm" onClick={() => { reset(); const next = { ...weights }; delete next[s.id]; setWeights(next); }}>Remove</button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={!first || !cutoff || !(Number(budget) > 0)} onClick={size}>{pending ? "Sizing…" : "Calculate sizes"}</button>
          {first && <button className="btn" onClick={() => { reset(); setWeights(Object.fromEntries(chosen.map(s => [s.id, "1"]))); }}>Equal weights</button>}
        </div>
        <p className="hint">Weights are relative. Each share of the budget is divided by that strategy’s daily standard deviation and rounded down. Actual losses may exceed this budget.</p>
      </fieldset>
      {error && <ErrorNote>{error}</ErrorNote>}
      {result && first && <>
        <div className="grid gap-3 md:grid-cols-3">
          <Kpi label="Shared calibration days" value={result.days} note={`${result.start} to ${result.end}`} />
          <Kpi label="Portfolio daily deviation" value={fmt(result.volatility)} note="Includes daily correlations" />
          <Kpi label="Historical max drawdown" value={fmt(result.worst)} note="At these sizes, before the split" />
        </div>
        {chosen.length > 1 && <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Daily P&amp;L correlation</th>{chosen.map(s => <th key={s.id} className="text-right">{s.name}</th>)}</tr></thead>
            <tbody>{chosen.map((s, i) => <tr key={s.id}><td>{s.name}</td>{result.correlation[i].map((v, j) => <td key={j} className="num">{num(v)}</td>)}</tr>)}</tbody>
          </table>
        </div>}
        {result.rows.some(r => !r.units) ? <p className="text-caution">At least one allocation cannot cover a single unit. Adjust the weights or remove that strategy before simulation.</p>
          : !simulate && <button className="btn-primary" onClick={() => setSimulate(true)}>Load sizes into Prop sim</button>}
        {simulate && <section className="space-y-4">
          <h2 className="text-lg font-semibold">Prop sim · {currency}</h2>
          <p className="hint">Review your firm’s current rules. Keep the simulation start at {cutoff} or later to exclude calibration trades. Changes below apply only to the simulation. Updating sizing above resets this form.</p>
          <FundedClient sources={sources} ruleSets={ruleSets} initial={{
            cutoff, days: first.daysPerYear === 365 ? 365 : 252,
            rows: chosen.map((s, i) => ({ name: s.name, strategyId: s.id, contracts: String(result.rows[i].units) })),
          }} />
        </section>}
      </>}
    </div>
  );
}
