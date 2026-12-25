"use client";

import { useState, useTransition } from "react";
import { runTrades, type RunTrades } from "@/app/runActions";
import { num } from "@/lib/format";
import { clockOn, ended, tradesCsv } from "@/lib/tradeList";
import { ErrorNote } from "./ui";

const SHOWN = 100;

/** Every trade of one version with its times and prices, rebuilt on the server so it can be checked on a chart. */
export function TradeList({ runId, combination }: { runId: string; combination: number }) {
  const [state, set] = useState<{ data?: RunTrades; error?: string }>({});
  const [all, setAll] = useState(false);
  const [busy, start] = useTransition();
  const load = () => start(async () => {
    const r = await runTrades({ runId, combination }).catch(() => ({ ok: false as const, error: "Could not rebuild the trades. Try again." }));
    set(r.ok ? { data: r.data } : { error: r.error });
  });
  const download = (d: RunTrades) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([tradesCsv(d.trades, d.zone)], { type: "text/csv" }));
    a.download = `trades-${runId}-${combination}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const { data, error } = state;
  return (
    <section className="space-y-2" aria-label="Every trade">
      <h3 className="font-medium">Every trade</h3>
      {!data ? (
        <>
          <p className="hint max-w-[72ch]">Entry and exit time and price of each trade, to check any of them on a chart.</p>
          <button type="button" className="btn" disabled={busy} onClick={load}>{busy ? "Rebuilding trades" : "Show the trades"}</button>
          {error && <ErrorNote>{error}</ErrorNote>}
        </>
      ) : (
        <>
          <p className={`text-[14.5px] ${data.matches === false ? "text-loss" : "text-dim"}`}>
            {data.matches ? "Rebuilt now, and they are the same trades the run stored. " : data.matches === false ? "Rebuilt now, these differ from what the run stored. The data or the engine has changed since. " : ""}
            {data.of_all ? `The first ${data.trades.length.toLocaleString("en-US")} of ${data.of_all.toLocaleString("en-US")} trades` : `${data.trades.length.toLocaleString("en-US")} trades`}
            {data.in_sample_to ? `, built-on days only, to ${data.in_sample_to}.` : "."}
          </p>
          <p className="hint max-w-[72ch]">
            Times are on the {data.zone} clock and mark the start of the bar the fill happened in. Prices include slippage.
            {data.futures && " Futures prices are back adjusted over contract rolls, so on a chart older trades sit a fixed amount away from the printed price. The points won or lost are the same."}
          </p>
          <button type="button" className="btn-ghost btn-sm" onClick={() => download(data)}>Download CSV</button>
          <div className="table-wrap max-h-[28rem] overflow-auto">
            <table className="table">
              <thead>
                <tr><th>#</th><th>Side</th><th>Entered</th><th className="text-right!">Price</th><th>Left</th><th className="text-right!">Price</th><th>Ended by</th><th className="text-right!">Profit</th></tr>
              </thead>
              <tbody>
                {(all ? data.trades : data.trades.slice(0, SHOWN)).map((t, i) => (
                  <tr key={i}>
                    <td className="num">{i + 1}</td>
                    <td>{t.side}</td>
                    <td className="num">{clockOn(t.entry_ts, data.zone)}</td>
                    <td className="num text-right">{num(t.entry)}</td>
                    <td className="num">{clockOn(t.exit_ts, data.zone)}</td>
                    <td className="num text-right">{num(t.exit)}</td>
                    <td>{ended(t.reason)}</td>
                    <td className={`num text-right ${t.pnl < 0 ? "text-loss" : "text-gain"}`}>{num(t.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!all && data.trades.length > SHOWN && <button type="button" className="btn-ghost btn-sm" onClick={() => setAll(true)}>{`Show all ${data.trades.length.toLocaleString("en-US")}`}</button>}
        </>
      )}
    </section>
  );
}
