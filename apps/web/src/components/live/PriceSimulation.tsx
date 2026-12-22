"use client";

import { useState } from "react";
import type { PriceMonteCarlo } from "@/lib/engine";
import { FanChart } from "../FanChart";
import { ErrorNote, Note } from "../ui";
import { price } from "./PriceChart";
import { useSeries } from "./useSeries";

const WHAT: Record<string, string> = {
  normal: "Each day is drawn from a bell curve with the swing size of the last 250 days.",
  bootstrap: "Each day is one real past day, picked at random. Big real moves stay in.",
  block: "Real days are picked five in a row, so calm spells and storms stay together.",
  garch: "Swing size follows today's conditions, and each shock is a real past one.",
};

/** Monte Carlo on stored daily closes. It needs no live connection. */
export function PriceSimulation({ market, symbol }: { market: string; symbol: string }) {
  const [horizon, setHorizon] = useState(5);
  const [method, setMethod] = useState("garch");
  const { data, error } = useSeries<PriceMonteCarlo>("/api/markets/montecarlo?" + new URLSearchParams({ market, symbol, horizon: String(horizon) }));
  const picker = (
    <label className="flex items-center gap-2 text-[14.5px] text-dim">Days ahead
      <select className="input num !w-auto" value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>{[1, 5, 10, 20].map((h) => <option key={h}>{h}</option>)}</select>
    </label>
  );
  const shown = data?.methods.find((m) => m.key === method) ?? data?.methods.at(-1);
  return (
    <section className="space-y-4" aria-label="Monte Carlo on past days">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[22px] font-semibold">Where the price could close, from past days</h2>
        {picker}
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : !data || !shown ? <p className="hint" role="status">Simulating from stored days.</p> : (
        <>
          <div role="group" aria-label="Method drawn" className="flex w-fit flex-wrap rounded-[6px] border border-line-strong p-0.5">
            {data.methods.map((m) => <button key={m.key} type="button" aria-pressed={m.key === shown.key} onClick={() => setMethod(m.key)}
              className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${m.key === shown.key ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{m.name}</button>)}
          </div>
          <FanChart title={shown.name} low={shown.bands.p5} mid={shown.bands.p50} high={shown.bands.p95} inner={[shown.bands.p25, shown.bands.p75]}
            start={`Close ${data.last}`} end={`${data.horizon} days later`} />
          <Note>{WHAT[shown.key]} Half the paths end in the darker band and 9 in 10 in the whole band. The middle line is flat on purpose: past drift is not carried forward.</Note>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Method</th><th className="text-right">9 in 10 close between</th><th className="text-right">Highest close on the way, 1 in 20</th><th className="text-right">Lowest close on the way, 1 in 20</th><th className="text-right">Past check of the 8 in 10 band</th></tr></thead>
              <tbody>
                {data.methods.map((m) => (
                  <tr key={m.key}>
                    <td>{m.name}</td>
                    <td className="num text-right font-semibold">{price(m.end.p5)} to {price(m.end.p95)}</td>
                    <td className="num text-right">{price(m.highest)}</td>
                    <td className="num text-right">{price(m.lowest)}</td>
                    <td className="num text-right">{m.checked.of ? `${m.checked.inside} of ${m.checked.of}` : "Not enough"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint max-w-[90ch]">
            {data.paths.toLocaleString("en-US")} paths from {data.returns} daily moves, {data.first} to {data.last}, last close {price(data.close)}. The past check redoes the method from earlier starting days
            and counts how often the real close landed inside the middle 8 in 10. A method that is right lands near 8 of 10. Closes only, so prices inside a day go further.
            {data.garch_needs ? ` GARCH is left out because it needs ${data.garch_needs} daily moves.` : ""}
          </p>
        </>
      )}
    </section>
  );
}
