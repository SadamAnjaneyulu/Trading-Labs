"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addLedgerEntry, deleteLedgerEntry } from "@/app/actions";
import { useOutput } from "./Output";
import { ErrorNote } from "./ui";

type Entry = { id: string; change: string; reason: string; dataset: string; combos: number | null; result: string; decision: string; createdAt: Date };
const DECISIONS = ["Continue", "Modify", "Freeze", "Promote", "Kill"] as const;

export function Ledger({ strategyId, entries }: { strategyId: string; entries: Entry[] }) {
  const router = useRouter();
  const { log } = useOutput();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const totalCombos = entries.reduce((a, e) => a + (e.combos ?? 0), 0);

  return (
    <section className="panel">
      <h2 className="panel-title">Research ledger</h2>
      <p className="-mt-2 mb-4 max-w-[70ch] text-[13.5px] leading-relaxed text-dim">
        <span className="num text-text">{entries.length}</span> {entries.length === 1 ? "experiment" : "experiments"} and{" "}
        <span className="num text-text">{totalCombos.toLocaleString("en-US")}</span> combinations logged. Each change tested on the same data
        raises the chance that the result is selection noise, so log every one.
      </p>
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Change</th>
              <th>Reason</th>
              <th>Data</th>
              <th className="text-right">Combos</th>
              <th>Result</th>
              <th>Decision</th>
              <th>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 && (
              <tr>
                <td colSpan={8} className="py-5 text-dim">
                  No experiments logged yet. Add the first one below: what you changed, why, on which data and how many combinations it tested.
                </td>
              </tr>
            )}
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="text-dim">{new Date(e.createdAt).toISOString().slice(0, 10)}</td>
                <td className="whitespace-normal">{e.change}</td>
                <td className="whitespace-normal text-dim">{e.reason}</td>
                <td className="text-dim">{e.dataset}</td>
                <td className="num">{e.combos ?? ""}</td>
                <td className="whitespace-normal">{e.result}</td>
                <td>{e.decision}</td>
                <td className="text-right">
                  {confirmId === e.id ? (
                    <span className="inline-flex gap-1">
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        aria-label={`Confirm removing experiment: ${e.change}`}
                        disabled={pending}
                        onClick={() =>
                          start(async () => {
                            setError(null);
                            const r = await deleteLedgerEntry(e.id);
                            setConfirmId(null);
                            if (!r.ok) return setError(r.error);
                            log(`Ledger entry removed: ${e.change}`);
                            router.refresh();
                          })
                        }
                      >
                        Remove
                      </button>
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirmId(null)} disabled={pending}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="btn-ghost btn-sm" aria-label={`Remove experiment: ${e.change}`} disabled={pending} onClick={() => setConfirmId(e.id)}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="mb-3 mt-6 text-[14px] font-semibold">Log an experiment</h3>
      <form
        className="grid gap-3 md:grid-cols-6"
        onSubmit={(ev) => {
          ev.preventDefault();
          const f = new FormData(ev.currentTarget);
          const form = ev.currentTarget;
          const combos = String(f.get("combos") ?? "").trim();
          start(async () => {
            setError(null);
            const r = await addLedgerEntry({
              strategyId,
              change: String(f.get("change") ?? ""),
              reason: String(f.get("reason") ?? ""),
              dataset: String(f.get("dataset") ?? ""),
              combos: combos ? Math.max(0, Math.floor(Number(combos))) : null,
              result: String(f.get("result") ?? ""),
              decision: String(f.get("decision")) as (typeof DECISIONS)[number],
            });
            if (!r.ok) return setError(r.error);
            log(`Ledger entry logged: ${r.data.change}`);
            form.reset();
            router.refresh();
          });
        }}
      >
        <input name="change" required className="input md:col-span-2" placeholder="Change, for example exit at 1.5 x ATR" aria-label="Change" />
        <input name="reason" className="input md:col-span-2" placeholder="Structural reason for the change" aria-label="Reason" />
        <input name="dataset" className="input" placeholder="Dataset and period" aria-label="Dataset" />
        <input name="combos" className="input num" type="number" min={0} placeholder="Combos" aria-label="Combinations tested" />
        <input name="result" className="input md:col-span-3" placeholder="Result" aria-label="Result" />
        <select name="decision" className="input" aria-label="Decision" defaultValue="Continue">
          {DECISIONS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <button className="btn-primary md:col-span-2" type="submit" disabled={pending}>
          Log experiment
        </button>
      </form>
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
    </section>
  );
}
