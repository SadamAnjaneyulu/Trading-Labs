"use client";

import { useState, useTransition } from "react";
import { runMonteCarlo } from "@/app/runActions";
import type { TradeMonteCarlo } from "@/lib/engine";
import { FanChart } from "./FanChart";
import { ErrorNote, Note } from "./ui";

const WHAT: Record<string, string> = {
  reshuffle: "The same trades in a random order. The total cannot change, only the drawdown on the way.",
  bootstrap: "Trades picked at random with repeats, the same count. It shows how much the total owes to which trades turned up.",
  block: "Trades picked five in a row, so winning and losing streaks stay together.",
  skip: "Each trade has a 1 in 10 chance of being missed, as happens when an order does not fill.",
};

const pc = (n: number) => `${n.toFixed(2)}%`;

/** Monte Carlo on one stored run's trades, rebuilt on the server. */
export function TradeSimulation({ runId, combination }: { runId: string; combination: number }) {
  const [state, set] = useState<{ data?: TradeMonteCarlo & { in_sample_to: string | null; of_all: number | null }; error?: string }>({});
  const [method, setMethod] = useState("block");
  const [busy, start] = useTransition();
  const run = () => start(async () => {
    const r = await runMonteCarlo({ runId, combination }).catch(() => ({ ok: false as const, error: "The simulation did not finish. Try again." }));
    set(r.ok ? { data: r.data } : { error: r.error });
  });
  const { data, error } = state;
  const shown = data?.methods.find((m) => m.key === method) ?? data?.methods[0];
  if (!data || !shown)
    return (
      <section className="space-y-2" aria-label="Monte Carlo on these trades">
        <h3 className="font-medium">Monte Carlo on these trades</h3>
        <p className="hint max-w-[72ch]">Four ways of replaying this version&apos;s trades, to see how much of its result and drawdown was luck of order and pick.</p>
        <button type="button" className="btn" disabled={busy} onClick={run}>{busy ? "Simulating" : "Run Monte Carlo"}</button>
        {error && <ErrorNote>{error}</ErrorNote>}
      </section>
    );
  return (
    <section className="space-y-3" aria-label="Monte Carlo on these trades">
      <h3 className="font-medium">Monte Carlo on these trades</h3>
      <p className="hint">{data.of_all ? `The first ${data.trades.toLocaleString("en-US")} of ${data.of_all.toLocaleString("en-US")}` : data.trades} trades, {data.runs.toLocaleString("en-US")} replays of each kind{data.in_sample_to ? `, in sample only, to ${data.in_sample_to}` : ""}. As it happened: return {pc(data.actual.return_pct)}, worst drawdown {pc(data.actual.drawdown_pct)}.</p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Replay</th><th className="text-right">Return, bad case (1 in 20)</th><th className="text-right">Return, middle</th><th className="text-right">Drawdown, middle</th><th className="text-right">Drawdown, 1 in 20</th><th className="text-right">Drawdown, 1 in 100</th><th className="text-right">Ended at a loss</th></tr></thead>
          <tbody>
            {data.methods.map((m) => (
              <tr key={m.key}>
                <td><button type="button" aria-pressed={m.key === shown.key} onClick={() => setMethod(m.key)} className={`cursor-pointer text-left underline ${m.key === shown.key ? "font-semibold text-accent" : ""}`}>{m.name}</button></td>
                <td className="num text-right">{pc(m.return_pct.p5)}</td>
                <td className="num text-right">{pc(m.return_pct.p50)}</td>
                <td className="num text-right">{pc(m.drawdown_pct.p50)}</td>
                <td className="num text-right">{pc(m.drawdown_pct.p95)}</td>
                <td className="num text-right">{pc(m.drawdown_pct.p99)}</td>
                <td className="num text-right">{(m.chance_of_loss * 100).toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <FanChart title={`${shown.name}: account value`} low={shown.bands.p5} mid={shown.bands.p50} high={shown.bands.p95} actual={data.actual.equity} start="First trade" end={`Trade ${data.trades}`} />
      <Note>{WHAT[shown.key]} The shaded area holds 9 in 10 replays and the dark line is what happened. This measures luck, not whether the rules have an edge.</Note>
    </section>
  );
}
