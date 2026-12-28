"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { runWindowStudy } from "@/app/app/studies/actions";
import { num, pct } from "@/lib/format";
import {
  DAYS, hoursFor, INSTRUMENTS, instrumentsFor, isUs, shownRows, STUDY_MARKETS, studyCsv,
  type Instrument, type SortKey, type StudyRequest, type StudyResult, type StudySymbol,
} from "@/lib/research/windowStudy";
import { Empty, ErrorNote } from "./ui";

type Stored = { id: string; tries: number; request: StudyRequest; result: StudyResult };

/** The first study asked for: ES, every 5 minutes, the oldest three stored years. */
const FIRST: StudyRequest = { symbol: "ES", instrument: "future", side: "buy", step: 5, first: "09:30", last: "16:00", start: "2021-12-28", end: "2024-12-27" };

const COLUMNS: [SortKey, string][] = [
  ["window", "Window"], ["trades", "Total trades"], ["trades_per_day", "Trades a day"], ["win", "Win rate"],
  ["pf", "Profit factor"], ["sharpe", "Sharpe"], ["return", "Return"], ["max_dd", "Max drawdown"],
];

export function WindowStudyClient({ stored }: { stored: Stored | null }) {
  const router = useRouter();
  const [form, setForm] = useState<StudyRequest>(stored?.request ?? FIRST);
  const [step, setStep] = useState(String(form.step));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (change: Partial<StudyRequest>) => setForm((f) => ({ ...f, ...change }));
  // Another market has other hours and other things to trade.
  const pick = (symbol: StudySymbol) =>
    set(isUs(symbol) === isUs(form.symbol) ? { symbol } : { symbol, instrument: instrumentsFor(symbol)[0], first: hoursFor(symbol).first, last: hoursFor(symbol).last });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await runWindowStudy({ ...form, step: Number(step) });
      if (!r.ok) return setError(r.error);
      router.push(`/app/studies?run=${r.id}`);
    });
  };

  return (
    <div className="space-y-6">
      <form onSubmit={submit} className="panel grid grid-cols-2 gap-4 md:grid-cols-4">
        <label className="field">Market
          <select className="input" value={form.symbol} onChange={(e) => pick(e.target.value as StudySymbol)}>
            {Object.keys(STUDY_MARKETS).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="field">Trade
          <select className="input" value={form.instrument} onChange={(e) => set({ instrument: e.target.value as Instrument })}>
            {instrumentsFor(form.symbol).map((i) => <option key={i} value={i}>{INSTRUMENTS[i]}</option>)}
          </select>
        </label>
        <label className="field">Side
          <select className="input" value={form.side} onChange={(e) => set({ side: e.target.value as "buy" | "sell" })}>
            <option value="buy">Buy</option>
            <option value="sell">Sell</option>
          </select>
        </label>
        <label className="field">Window, minutes
          <input className="input" type="number" min={1} max={390} required value={step} onChange={(e) => setStep(e.target.value)} />
        </label>
        <label className="field">From time, {hoursFor(form.symbol).zone}
          <input className="input" type="time" required value={form.first} onChange={(e) => set({ first: e.target.value })} />
        </label>
        <label className="field">To time, {hoursFor(form.symbol).zone}
          <input className="input" type="time" required value={form.last} onChange={(e) => set({ last: e.target.value })} />
        </label>
        <label className="field">First day
          <input className="input" type="date" required value={form.start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label className="field">Last day
          <input className="input" type="date" required value={form.end} onChange={(e) => set({ end: e.target.value })} />
        </label>
        <div className="col-span-2 flex flex-wrap items-center gap-3 md:col-span-4">
          <button type="submit" className="btn-primary" disabled={pending}>{pending ? "Running…" : "Run the study"}</button>
          <span className="hint">One trade a window a day, in at its first open and out at its last close. Days held back for the final exam are never read.</span>
        </div>
      </form>
      {error && <ErrorNote>{error}</ErrorNote>}
      {stored ? <Results stored={stored} /> : <Empty>Pick a market and press Run the study. Each study is saved under Runs.</Empty>}
    </div>
  );
}

function Results({ stored }: { stored: Stored }) {
  const { result, request } = stored;
  const [on, setOn] = useState<string>("All days");
  const [sort, setSort] = useState<SortKey>("window");
  const [before, setBefore] = useState(false);
  const rows = shownRows(result.rows, on, sort, before);
  const g = before ? "gross_" : "";

  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([studyCsv(result.rows)], { type: "text/csv" }));
    a.download = `windows_${request.symbol}_${request.instrument}_${request.side}_${request.step}m.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <section className="space-y-4" aria-label="Result">
      <div className="max-w-[80ch] space-y-1">
        <p className="text-lead">{result.what}</p>
        <p className="num text-label text-dim">{result.sessions.toLocaleString("en-US")} trading days, {result.first_day} to {result.last_day}. Counted as {stored.tries.toLocaleString("en-US")} tries on {request.symbol}.</p>
        {result.notes.map((n) => <p key={n} className="hint">{n}</p>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Weekday">
          {DAYS.map((d) => <button key={d} type="button" aria-pressed={on === d} onClick={() => setOn(d)} className={on === d ? "btn btn-sm !border-accent !text-accent" : "btn-ghost btn-sm"}>{d}</button>)}
        </div>
        <label className="ml-auto flex items-center gap-2 text-label text-dim">
          <input type="checkbox" checked={before} onChange={(e) => setBefore(e.target.checked)} /> Before costs
        </label>
        <button type="button" className="btn btn-sm" onClick={download}>Download CSV</button>
      </div>
      <div className="table-wrap table-scroll max-h-[70vh] overflow-y-auto">
        <table className="table">
          <thead>
            <tr>
              {COLUMNS.map(([key, label]) => (
                <th key={key} className={key === "window" ? "" : "text-right"} aria-sort={sort === key ? (key === "window" || key === "max_dd" ? "ascending" : "descending") : undefined}>
                  <button type="button" onClick={() => setSort(key)} className={`cursor-pointer ${sort === key ? "font-semibold text-accent" : "hover:text-text"}`}>{label}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ret = r[`${g}return`], sharpe = r[`${g}sharpe`], factor = r[`${g}pf`];
              return (
                <tr key={r.window}>
                  <td className="num !text-left">{r.window}</td>
                  <td className="num">{r.trades.toLocaleString("en-US")}</td>
                  <td className="num">{num(r.trades_per_day)}</td>
                  <td className="num">{pct(r[`${g}win`], 1)}</td>
                  <td className="num">{factor === null && r.trades > 0 ? "no losses" : num(factor)}</td>
                  <td className={`num ${(sharpe ?? 0) < 0 ? "text-loss" : ""}`}>{num(sharpe)}</td>
                  <td className={`num ${(ret ?? 0) < 0 ? "text-loss" : ""}`}>{pct(ret, 2)}</td>
                  <td className="num">{pct(r[`${g}max_dd`], 2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
