"use client";

import { useState } from "react";
import { pct01 } from "@/lib/format";
import { ErrorNote } from "../ui";
import { price } from "./PriceChart";

type Row = {
  id: string; kind: string; day: string; asAt: string; horizonEnd: string; price: number; sdPoints: number;
  upChance: number | null; outClose: number | null; moveSd: number | null; stale: boolean;
};
type Record_ = { rows: Row[]; saved: number; settled: number; waiting: string | null };

const NAME: Record<string, string> = { morning: "9:15 card", during: "During the day", next15: "Next 15 minutes" };

/** The forecasts shown so far, against what then happened. */
export function ForecastRecord() {
  const [data, setData] = useState<Record_>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function read() {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/markets/forecasts", { signal: AbortSignal.timeout(65_000) });
      const body = await r.json();
      if (r.ok) setData(body);
      else setError(body.error || "The record could not be read.");
    } catch {
      setError("The record could not be read. Try again.");
    }
    setBusy(false);
  }
  return (
    <section className="panel space-y-4" aria-label="Forecast record">
      <h2 className="panel-title">Forecast record</h2>
      <p className="hint">Every forecast these panels show is saved before its time is up. Nothing runs by itself, so a day you did not open a panel has no forecast.</p>
      <button type="button" className="btn-primary" onClick={read} disabled={busy}>{busy ? "Reading" : data ? "Read again" : "Show the record"}</button>
      {error && <ErrorNote>{error}</ErrorNote>}
      {data && (
        <>
          <p className="text-[15.5px]"><b className="num">{data.saved}</b> saved, <b className="num">{data.settled}</b> with what happened.{data.saved > data.rows.length && ` The newest ${data.rows.length} are below.`}</p>
          {data.waiting && <p className="text-[15px] font-medium text-caution">{data.waiting}</p>}
          {!!data.rows.length && (
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Day</th><th>Forecast</th><th>From, to</th><th className="text-right">Price then</th><th className="text-right">1 SD, points</th><th className="text-right">Up chance</th><th className="text-right">Price after</th><th className="text-right">Moved, SD</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="num">{r.day}{r.stale && " (old data)"}</td>
                      <td>{NAME[r.kind] ?? r.kind}</td>
                      <td className="num">{r.asAt} to {r.horizonEnd}</td>
                      <td className="num text-right">{price(r.price)}</td>
                      <td className="num text-right">{price(r.sdPoints)}</td>
                      <td className="num text-right">{r.upChance === null ? "" : pct01(r.upChance, 0)}</td>
                      <td className="num text-right">{r.outClose === null ? "waiting" : price(r.outClose)}</td>
                      <td className="num text-right">{r.moveSd === null ? "" : `${r.moveSd > 0 ? "+" : ""}${r.moveSd.toFixed(2)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
