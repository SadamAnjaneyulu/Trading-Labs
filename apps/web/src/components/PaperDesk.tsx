"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { paperAction, exportPaper } from "@/app/paperActions";
import { providers, type Book } from "@/lib/paper";
import { cash, currencyFor } from "@/lib/propDesk";
import type { GateVerdict } from "@/lib/gates";
import { Empty, ErrorNote, GateBadge, Kpi } from "./ui";
import { useOutput } from "./Output";

type Strategy = { id: string; name: string; market: string; stage: string; gates: GateVerdict };
const placeholder = { Manual: "NIFTY", Groww: "NSE:RELIANCE", Zerodha: "NSE:INFY", "ICICI Direct": "NSE|ICICIBANK|cash", ProjectX: "CON.F.US.…" };
const fields = [
  ["tick", "Tick size", "any", "0.00000001"], ["point", "Value per point per unit", "any", "0.00000001"],
  ["fee", "Round trip fee per unit", "any", "0"], ["slip", "Slippage ticks per side", "1", "0"],
  ["max", "Maximum units", "1", "1"], ["loss", "Daily stop per book", "any", "0.01"],
];
/** `only` keeps the desk to one strategy's books, for the tab on that strategy. */
export function PaperDesk({ initial, strategies, only }: { initial: Book[]; strategies: Strategy[]; only?: string }) {
  const [list, setList] = useState(initial);
  const [id, setId] = useState(initial[0]?.id);
  const [creating, setCreating] = useState(!initial.length);
  const [sid, setSid] = useState(strategies[0]?.id);
  const [source, setSource] = useState<typeof providers[number]>("Manual");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const { log } = useOutput();
  const book = list.find(x => x.id === id) ?? list[0];
  const selected = strategies.find(s => s.id === sid) ?? strategies[0];
  if (!selected) return <Empty title="Register a strategy first" action={<Link href="/app/strategies/new" className="btn">New strategy</Link>}>Create a strategy to link its paper book and validation record.</Empty>;
  const currency = currencyFor(selected.market);
  function submit(input: Parameters<typeof paperAction>[0]) {
    setError("");
    start(async () => {
      const r = await paperAction(input);
      if (!r.ok) return setError(r.error);
      const mine = only ? r.data.filter(b => b.strategyId === only) : r.data;
      setList(mine);
      if (input && "create" in input) { setId(mine[0].id); setCreating(false); }
      if (input) log(`Paper · ${"create" in input ? "Book created" : input.command.kind + " recorded"}`);
    });
  }
  const act = (command: import("@/lib/paper").Command) => submit({ id: book.id, version: book.version, command });
  const s = book?.state;
  const cfg = book?.settings;
  const money = (n: number) => cash(cfg.currency, n);
  return <fieldset className="min-w-0 space-y-5" disabled={pending}>
    <div className="flex flex-wrap items-center gap-2">
      {list.length > 0 && <><select className="input max-w-sm" aria-label="Paper book" value={book.id} onChange={e => { setError(""); setId(e.target.value); setCreating(false); }}>
        {list.map(b => <option key={b.id} value={b.id}>{strategies.find(t => t.id === b.strategyId)?.name} · {b.provider} · {b.symbol}</option>)}
      </select><button className="btn" onClick={() => { setCreating(!creating); setError(""); }}>{creating ? "Back to book" : "New book"}</button></>}
      <button className="btn-ghost" onClick={() => submit(null)}>{pending ? "Updating…" : "Refresh"}</button>
    </div>
    {error && <ErrorNote>{error}</ErrorNote>}
    {creating || !book ? <form className="panel space-y-4" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const n = (k: string) => Number(form.get(k));
      submit({ create: { strategyId: sid, provider: source, symbol: String(form.get("symbol")), settings: {
        currency, tick: n("tick"), point: n("point"), fee: n("fee"), slip: n("slip"), max: n("max"), loss: n("loss"),
      } } });
    }}>
      <h2 className="panel-title">Create a simulated book · {currency}</h2>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="field">Strategy<select className="input" value={sid} onChange={e => { setSid(e.target.value); setSource("Manual"); }}>
          {strategies.map(t => <option key={t.id} value={t.id}>{t.name} · {t.stage}</option>)}</select></label>
        <label className="field">Quote source<select className="input" value={source} onChange={e => setSource(e.target.value as typeof source)}>
          {providers.map(p => <option key={p} disabled={p !== "Manual" && (p === "ProjectX" ? selected.market !== "US futures prop" : currency !== "INR")}>{p}</option>)}</select></label>
        <label className="field">Instrument key<input className="input" name="symbol" key={source + sid} placeholder={placeholder[source]} required /></label>
      </div>
      <div className="flex flex-wrap items-center gap-2"><GateBadge v={selected.gates} /><span className="hint">Paper testing is available before validation. This leaves the strategy stage unchanged.</span></div>
      <div key={sid} className="grid gap-4 sm:grid-cols-3">{fields.map(([name, label, step, min]) => <label key={name} className="field">{label}
        <input className="input num" type="number" name={name} required min={min} step={step} /></label>)}</div>
      <p className="hint">One unit is a contract, lot or share. Include the lot multiplier once in the point value. Manual quotes are for practice. A broker source requires a separate read-only feed runner.</p>
      <button className="btn-primary">Create paper book</button>
    </form> : <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Position" value={s.qty || "Flat"} note={s.qty ? `Entry ${s.entry}` : book.symbol} />
        <Kpi label="Closed P&L" value={money(s.realized)} note="Since creation" />
        <Kpi label="Open P&L" value={money(s.marked)} note="After estimated exit costs" />
        <Kpi label="Session realized P&L" value={money(s.dayNet)} note={s.halted ? "Stopped for session" : `Stop at −${money(cfg.loss)}`} />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="panel space-y-3">
          <h2 className="panel-title">{book.provider} · {book.symbol}</h2>
          <p className="num text-xl">{s.quote ? `${s.quote.bid} bid  /  ${s.quote.ask} ask` : "Waiting for a quote"}</p>
          <p className="hint">{s.quote?.at ?? "No feed received"} · {cfg.currency} · v{book.version}</p>
          {book.provider === "Manual" ? <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            act({ kind: "tick", quote: { bid: Number(f.get("bid")), ask: Number(f.get("ask")), at: new Date().toISOString() } });
          }}>
            {["bid", "ask"].map(k => <label key={k} className="field w-24 capitalize">{k}<input type="number" name={k} required step="any" min="0" className="input num" /></label>)}
            <button className="btn">Send quote</button></form>
          : <><p className="hint">Use this book ID with the quote runner. Refresh to see the latest snapshot.</p><code className="break-all">{book.id}</code></>}
          <p className="hint">Tick {cfg.tick} · Point value {money(cfg.point)} · Round trip {money(cfg.fee)} per unit · Slippage {cfg.slip} ticks per side</p>
        </section>
        <section className="panel space-y-3">
          <h2 className="panel-title">Paper order</h2>
          {s.pending ? <><p>Queued {s.pending.side} · {s.pending.units} units</p><button className="btn" onClick={() => act({ kind: "cancel" })}>Cancel signal</button></>
            : s.qty ? <button className="btn-primary" onClick={() => act({ kind: "order", order: { side: "close", units: Math.abs(s.qty) } })}>Queue close</button>
            : <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
              e.preventDefault();
              const button = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
              if (button) act({ kind: "order", order: { side: button.value === "buy" ? "buy" : "sell", units: Number(new FormData(e.currentTarget).get("units")) } });
            }}>
              <label className="field w-24">Units<input className="input num" name="units" type="number" min={1} max={cfg.max} defaultValue={1} required /></label>
              <button className="btn" value="buy" disabled={s.halted}>Paper buy</button><button className="btn" value="sell" disabled={s.halted}>Paper sell</button>
            </form>}
          <p className="hint">Signals need a newer quote within 60 seconds. Buy fills use ask, sell fills use bid. Stops are checked only on quotes received, so gaps can exceed the limit. Max {cfg.max} units. The session resets at {cfg.currency === "USD" ? "17:00 Chicago" : "midnight Kolkata"} against the last received mark.</p>
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2>Recent activity</h2>
        <button className="btn" onClick={() => start(async () => {
          const r = await exportPaper(book.id);
          if (!r.ok) return setError(r.error);
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([r.data], { type: "text/csv" }));
          a.download = "paper-" + book.id + ".csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        })}>Export closed trades</button>
      </div>
      <div className="table-wrap"><table className="table"><thead><tr><th>Time</th><th>Event</th><th>Units</th><th>Fill</th><th>Net P&amp;L</th></tr></thead>
        <tbody>{book.events.map((e, i) => <tr key={i}><td>{e.at}</td><td>{e.action}</td><td>{e.qty ?? "—"}</td><td>{e.price ?? "—"}</td><td>{e.pnl == null ? "—" : money(e.pnl)}</td></tr>)}</tbody>
      </table></div>
      <p className="hint">Import the CSV in <Link className="underline" href="/app/lab">Import trades</Link> as a paper forward history for comparison in Prop desk.</p>
    </>}
  </fieldset>;
}
