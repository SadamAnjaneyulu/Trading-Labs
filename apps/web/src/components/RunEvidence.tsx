"use client";

import { useEffect, useState } from "react";
import { runCharts, type RunCharts } from "@/app/runActions";
import type { Check } from "@/lib/runView";
import { monthlyReturns } from "@/lib/runView";
import { EquityCharts, Months } from "./ResultCharts";
import { TradeList } from "./TradeList";
import { TradeSimulation } from "./TradeSimulation";
import { ErrorNote } from "./ui";

const REASONS: Record<string, [string, string]> = {
  stop: ["stop", "bg-loss"], target: ["target", "bg-gain"], signal: ["signal", "bg-dim"], time: ["time limit", "bg-mute"],
  session_end: ["session end", "bg-mute"], data_end: ["end of data", "bg-mute"], ambiguous: ["stop and target in one bar", "bg-caution"],
};

const STATE: Record<Check["state"], [string, string]> = {
  pass: ["Pass", "text-gain"], fail: ["Fail", "text-loss"], "not run": ["Not run", "text-mute"], "first look": ["First look", "text-dim"],
  "your call": ["Your call", "text-dim"], "no limit": ["No limit set", "text-mute"], "no value": ["No value", "text-mute"],
};

function Exits({ reasons }: { reasons: Record<string, number> }) {
  const parts = Object.entries(reasons).filter(([, n]) => n > 0);
  const total = parts.reduce((a, [, n]) => a + n, 0);
  if (!total) return null;
  return (
    <figure className="space-y-1.5">
      <figcaption className="font-medium">How trades ended</figcaption>
      <div className="flex h-4 gap-px overflow-hidden rounded-[3px]" aria-hidden>
        {parts.map(([k, n]) => <div key={k} className={REASONS[k]?.[1] ?? "bg-mute"} style={{ width: `${(n / total) * 100}%` }} />)}
      </div>
      <p className="num text-xs text-dim">{parts.map(([k, n]) => `${REASONS[k]?.[0] ?? k} ${n}`).join(" · ")}</p>
    </figure>
  );
}

/** Charts and checks for one combination. The user chooses which; the first is shown until then. */
export function RunEvidence({ runId, combinations, checks, noCharts }: { runId: string; combinations: string[]; checks: Check[][]; noCharts: string | null }) {
  const [combination, setCombination] = useState(1);
  const [state, setState] = useState<{ for: number; data?: RunCharts; error?: string } | null>(null);
  useEffect(() => {
    if (noCharts) return;
    let live = true;
    runCharts({ runId, combination })
      .then((r) => live && setState(r.ok ? { for: combination, data: r.data } : { for: combination, error: r.error }))
      .catch(() => live && setState({ for: combination, error: "Could not rebuild the trades. Reload the page to try again." }));
    return () => { live = false; };
  }, [runId, combination, noCharts]);
  const now = state?.for === combination ? state : null;
  const c = now?.data;
  const rows = checks[combination - 1] ?? [];
  return (
    <section className="panel mt-4 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="panel-title mb-0">Charts and checks</h2>
        {combinations.length > 1 && (
          <label className="field max-w-full">
            Combination
            <select className="input max-w-full" value={combination} onChange={(e) => setCombination(Number(e.target.value))}>
              {combinations.map((t, i) => <option key={i} value={i + 1}>{`${i + 1}. ${t}`}</option>)}
            </select>
          </label>
        )}
      </div>
      {noCharts ? (
        <p className="hint">{noCharts}</p>
      ) : !now ? (
        <p className="hint" role="status">Rebuilding this combination&apos;s trades from the data.</p>
      ) : now.error ? (
        <ErrorNote>{now.error}</ErrorNote>
      ) : c ? (
        <div>
          <p className={`text-[14.5px] ${c.matches ? "text-dim" : "text-loss"}`}>
            {c.matches
              ? "Rebuilt just now: trade count, Sharpe and return equal the stored run."
              : "Rebuilt just now, and it does NOT equal the stored run. The data or the engine has changed since. These charts show the new result."}
            {c.in_sample_to ? ` In sample only, to ${c.in_sample_to}, so out of sample is not looked at again.` : ""}
          </p>
          {c.curve.length ? (
            <div className="space-y-5">
              <EquityCharts trades={c.curve} capital={c.capital} total={c.total} />
              <Months data={monthlyReturns(c.curve, c.capital)} />
              <Exits reasons={c.exit_reasons} />
              <TradeList key={`trades:${runId}:${combination}`} runId={runId} combination={combination} />
              <TradeSimulation key={`${runId}:${combination}`} runId={runId} combination={combination} />
            </div>
          ) : (
            <p className="hint mt-2">This combination made no trades, so there is nothing to draw.</p>
          )}
        </div>
      ) : null}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Check</th><th>Value</th><th>State</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td className="wrap">{r.label}</td>
                  <td className="num wrap">{r.value || <span className="text-mute">None yet</span>}</td>
                  <td className={STATE[r.state][1]}>{STATE[r.state][0]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
