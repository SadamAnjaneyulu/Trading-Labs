"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { askDemoAgent, monitorDemo, runDemoBacktest, setupDemo, simulateDemo, updateDemoPaper, validateDemo } from "@/app/demoActions";
import type { Result } from "@/app/actions";
import { demoPrompt } from "@/lib/demo";
import type { BacktestResult, FundedRun, ValidateResult } from "@/lib/engine";
import { num, pct01 } from "@/lib/format";
import type { Book } from "@/lib/paper";
import type { Monitor } from "@/lib/propDesk";
import { LinePlot } from "./Plots";
import { ToolResultView } from "./ResearchResults";
import { ErrorNote, Kpi } from "./ui";

type Step = "Data" | "Backtest" | "Validation" | "Prop sim" | "Paper" | "Forward check";
type Strategy = { id: string; _count: { trades: number }; forwardSnapshot: { count: number } | null };
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (v?: number | null) => v == null ? "n/a" : usd.format(v);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Stage({ label, title, children, active, complete = false }: {
  label: Step; title: string; children: ReactNode; active: boolean; complete?: boolean;
}) {
  const id = label.toLowerCase().replaceAll(" ", "-");
  return <section id={id} className={`panel scroll-mt-6 space-y-4 ${active ? "border-accent/50" : ""}`} aria-labelledby={id + "-title"}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><p className="hint font-mono uppercase tracking-wider">{label}</p><h2 id={id + "-title"} className="mt-1 text-lg font-semibold">{title}</h2></div>
      {complete && <span className="chip text-gain">Complete</span>}
    </div>
    {children}
  </section>;
}

export function DemoWorkflow({ agentAvailable, initialStrategy, initialBook }: {
  agentAvailable: boolean; initialStrategy: Strategy | null; initialBook: Book | null;
}) {
  const [strategy, setStrategy] = useState(initialStrategy);
  const [tradeCount, setTradeCount] = useState(initialStrategy?._count.trades ?? 0);
  const [backtest, setBacktest] = useState<BacktestResult>();
  const [answer, setAnswer] = useState("");
  const [warning, setWarning] = useState("");
  const [validation, setValidation] = useState<ValidateResult & { oos_looks_before: number }>();
  const [sim, setSim] = useState<FundedRun>();
  const [contracts, setContracts] = useState(4);
  const [book, setBook] = useState(initialBook);
  const [monitor, setMonitor] = useState<Monitor>();
  const [busy, setBusy] = useState<Step | null>(null);
  const [error, setError] = useState<{ step: Step; message: string } | null>(null);

  async function run<T>(step: Step, action: () => Promise<Result<T>>, receive: (result: T) => void) {
    if (busy) return;
    setBusy(step);
    setError(null);
    try {
      const result = await action();
      if (result.ok) receive(result.data);
      else setError({ step, message: result.error });
    } catch {
      setError({ step, message: "The request did not finish. Reload to check saved progress before retrying." });
    } finally {
      setBusy(null);
    }
  }

  function acceptBacktest(result: BacktestResult) {
    setBacktest(result);
    setTradeCount(result.rows[0].metrics.total_trades);
    setValidation(undefined);
    setSim(undefined);
    setMonitor(undefined);
  }

  const feedback = (step: Step) => error?.step === step ? <ErrorNote>{error.message}</ErrorNote> :
    busy === step ? <p className="hint" role="status">Running {step.toLowerCase()}…</p> : null;

  const first = backtest?.trades?.[0];
  let total = 0;
  const curve = backtest?.trades?.map(t => total += t.pnl);
  const pending = book?.state.pending;
  const qty = book?.state.qty ?? 0;
  const paper = (action: Parameters<typeof updateDemoPaper>[0]) =>
    run("Paper", () => updateDemoPaper(action, book?.version), setBook);

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-2" aria-label="Demo stages">
        {(["Data", "Backtest", "Validation", "Prop sim", "Paper", "Forward check"] as const).map(label =>
          <a key={label} href={"#" + label.toLowerCase().replaceAll(" ", "-")} className="btn-ghost btn-sm">{label}</a>)}
      </nav>

      <Stage label="Data" title="Load the sample futures series" complete={!!strategy} active={!strategy}>
        <p className="text-sm text-dim">Load 18,720 five-minute bars from 240 synthetic sessions. The desk reserves the final 60 sessions for validation.</p>
        {strategy ? <>
          <div className="grid gap-2 sm:grid-cols-3">
            <Kpi label="Lake series" value="TL-ORB-V1" note="demo market · 5m" />
            <Kpi label="Development" value="180 sessions" note="Jan 6 – Sep 12, 2025" />
            <Kpi label="Holdout" value="60 sessions" note="Sep 15 – Dec 5, 2025" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/app/data" className="btn btn-sm">View in Data</Link>
            <Link href={`/app/strategies/${strategy.id}`} className="btn btn-sm">Open demo strategy</Link>
          </div>
        </> : <button className="btn-primary" disabled={!!busy} onClick={() => run("Data", setupDemo, result =>
          setStrategy({ id: result.strategyId, _count: { trades: 0 }, forwardSnapshot: null }))}>Load synthetic data</button>}
        {feedback("Data")}
      </Stage>

      <Stage label="Backtest" title="Ask the agent to test the breakout" active={!!strategy && !tradeCount} complete={tradeCount > 0}>
        <blockquote className="rounded-lg border border-line bg-desk p-4 text-sm leading-relaxed text-dim">{demoPrompt}</blockquote>
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={!!busy || !strategy || !agentAvailable} onClick={() => run("Backtest", askDemoAgent, result => {
            acceptBacktest(result.result);
            setAnswer(result.answer);
            setWarning(result.warning ?? "");
          })}>Ask the agent</button>
          <button className="btn" disabled={!!busy || !strategy} onClick={() => run("Backtest", runDemoBacktest, result => {
            acceptBacktest(result);
            setAnswer("");
            setWarning("");
          })}>Run backtest</button>
        </div>
        <p className="hint">{agentAvailable ? "Run backtest sends the same fixed request directly to the engine." : "The model provider is unavailable. Run backtest sends the fixed request directly to the engine."}</p>
        {feedback("Backtest")}
        {tradeCount > 0 && <p className="hint">{tradeCount} development trades saved to the demo strategy.</p>}
        {first && <p className="rounded-lg border-l-2 border-accent bg-desk p-3 text-sm text-dim">
          First signal triggered a {first.side} entry at {num(first.entry)} on the {clock.format(new Date(first.entry_ts))} bar in Chicago time.
          The trade exited at {num(first.exit)} ({first.reason}) for {money(first.pnl)} after costs.
        </p>}
        {backtest && <ToolResultView tool="run_backtest" result={backtest} />}
        {!!curve?.length && <LinePlot title="Development cumulative net P&L in USD" labels={backtest!.trades!.map(t => t.session ?? t.exit_ts.slice(0, 10))} values={curve} />}
        {answer && <div className="rounded-lg border border-line bg-desk p-4">
          <h3 className="mb-2 font-medium">Agent response</h3>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-dim">{answer}</p>
        </div>}
        {warning && <ErrorNote>{warning}</ErrorNote>}
      </Stage>

      <Stage label="Validation" title="Open the held-out period" active={false} complete={!!validation}>
        <p className="text-sm text-dim">Keep the 30-minute rule fixed and test the final 60 sessions. Compare the original result with an extra $25 per trade.</p>
        <button className="btn" disabled={!!busy || !tradeCount} onClick={() => run("Validation", validateDemo, setValidation)}>Validate the holdout</button>
        {feedback("Validation")}
        {validation && <>
          <div className="grid gap-2 sm:grid-cols-2">
            <Kpi label="Held-out P&L" value={money(validation.rows[0]?.out_of_sample.net_pnl)} note={`${validation.out_of_sample.sessions} sessions`} accent />
            <Kpi label="Held-out P&L with extra costs" value={money(validation.rows[0]?.cost_stress?.[0]?.out_of_sample.net_pnl)} note="$25 more per trade" />
          </div>
          <ToolResultView tool="validate_strategy" result={validation} />
        </>}
      </Stage>

      <Stage label="Prop sim" title="Test an evaluation with the saved trades" active={false} complete={!!sim}>
        <p className="text-sm text-dim">Resample the 180 development trades across 10,000 attempts. The example uses a $50,000 account, a $2,000 target, a $1,500 end-of-day trailing drawdown and an $800 daily loss limit. An attempt allows 5 to 30 trading days.</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="field">Contracts
            <select className="input" value={contracts} disabled={!!busy || !tradeCount} onChange={e => setContracts(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button className="btn" disabled={!!busy || !tradeCount} onClick={() => run("Prop sim", () => simulateDemo(contracts), setSim)}>Run prop simulation</button>
          <Link href="/app/funded" className="btn-ghost">Open Prop sim</Link>
        </div>
        {feedback("Prop sim")}
        {sim && <div className="grid gap-2 sm:grid-cols-3">
          <Kpi label={`Pass rate · ${sim.contracts?.[0]} contracts`} value={pct01(sim.pass_rate, 2)} accent />
          <Kpi label="Drawdown failures" value={pct01(sim.fail_drawdown, 2)} note={`${pct01(sim.timed_out, 2)} timed out`} />
          <Kpi label="Median days to pass" value={num(sim.median_days_to_pass, 0)} note="Among successful attempts" />
        </div>}
      </Stage>

      <Stage label="Paper" title="Replay a buy and a stop exit" active={false} complete={!!book?.events.some(event => event.pnl != null)}>
        <p className="text-sm text-dim">Queue one contract and use the entry quote to fill it. Then queue the exit and send the stop quote. Both fills include the same point value, tick and fees as the backtest.</p>
        {book ? <>
          <div className="grid gap-2 sm:grid-cols-3">
            <Kpi label="Position" value={qty ? `${qty} at ${num(book.state.entry)}` : "Flat"} />
            <Kpi label="Queued instruction" value={pending?.side ?? "None"} note={pending ? "Valid for 60 seconds after queueing" : undefined} />
            <Kpi label="Realized paper P&L" value={money(book.state.realized)} />
          </div>
          <div className="flex flex-wrap gap-2">
            {pending ? <>
              <span className="hint self-center">{qty > 0 ? "Bid 5,993.50 · Ask 5,993.75" : "Bid 6,003.25 · Ask 6,003.50"}</span>
              <button className="btn-primary" disabled={!!busy} onClick={() => paper("quote")}>Send {pending.side === "close" ? "exit" : "entry"} quote</button>
              <button className="btn" disabled={!!busy} onClick={() => paper("cancel")}>Cancel instruction</button>
            </> : <button className="btn-primary" disabled={!!busy || (qty === 0 && book.state.halted)} onClick={() => paper(qty ? "close" : "buy")}>
              {qty ? "Queue close" : "Queue buy"}
            </button>}
            <Link href="/app/paper" className="btn-ghost">Open Paper trading</Link>
          </div>
          {book.state.halted && <p className="hint">The $100 daily loss stop is active for this book.</p>}
          {book.events.length > 0 && <ol className="space-y-2 border-t border-line pt-3" aria-label="Recent paper events">
            {book.events.slice(0, 5).map((e, i) => <li key={i} className="flex flex-wrap justify-between gap-2 text-sm">
              <span>{e.action}</span><span className="num text-dim">{e.price == null ? "" : num(e.price)} {e.pnl == null ? "" : money(e.pnl)}</span>
            </li>)}
          </ol>}
        </> : <button className="btn" disabled={!!busy || !tradeCount} onClick={() => paper("open")}>Open demo paper book</button>}
        {feedback("Paper")}
      </Stage>

      <Stage label="Forward check" title="Compare a later paper history" active={false} complete={!!monitor}>
        <p className="text-sm text-dim">Load the 40 later synthetic outcomes and check them against the development backtest. This longer history is a separate exercise from the fills above.</p>
        <button className="btn" disabled={!!busy || !tradeCount} onClick={() => run("Forward check", monitorDemo, setMonitor)}>Check forward performance</button>
        {feedback("Forward check")}
        {monitor && <>
          <div className="grid gap-2 sm:grid-cols-3">
            <Kpi label="Forward net" value={money(monitor.net)} />
            <Kpi label="Current drawdown" value={money(monitor.depth)} />
            <Kpi label="Prop desk status" value={monitor.status} note={`${monitor.observed} observed trades`} />
          </div>
          <LinePlot title="Forward cumulative net P&L in USD" labels={monitor.curve.map(p => p.day)} values={monitor.curve.map(p => p.value)} />
          <ul className="space-y-1 text-sm text-dim">{monitor.events.map(event =>
            <li key={event.trade}>Trade {event.trade} · {event.status} at {money(event.depth)} drawdown</li>)}</ul>
          <Link href="/app/prop" className="btn btn-sm">Open Prop desk</Link>
        </>}
      </Stage>
    </div>
  );
}
