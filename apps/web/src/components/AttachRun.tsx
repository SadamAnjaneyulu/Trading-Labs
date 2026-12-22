"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { attachRun } from "@/app/actions";
import { ErrorNote } from "./ui";

/** Puts this run's numbers on a strategy. With several combinations the user says which one; none is picked for them. */
export function AttachRun({ runId, combinations, strategies }: { runId: string; combinations: string[]; strategies: { id: string; name: string }[] }) {
  const [strategyId, setStrategy] = useState("");
  const [combination, setCombination] = useState("");
  const [done, setDone] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const many = combinations.length > 1;
  if (!strategies.length)
    return (
      <p className="text-[14px] text-dim">
        To put these numbers on a strategy, first <Link href="/app/strategies/new" className="underline">create one</Link> without an imported trade list.
      </p>
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="field">
          Attach to strategy
          <select className="input" value={strategyId} onChange={(e) => { setStrategy(e.target.value); setDone(null); }}>
            <option value="">Choose a strategy</option>
            {strategies.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        {many && (
          <label className="field max-w-full">
            Which combination is the strategy
            <select className="input max-w-full" value={combination} onChange={(e) => { setCombination(e.target.value); setDone(null); }}>
              <option value="">Choose one</option>
              {combinations.map((c, i) => (
                <option key={i} value={i + 1}>{`${i + 1}. ${c}`}</option>
              ))}
            </select>
          </label>
        )}
        <button
          className="btn-primary"
          type="button"
          disabled={pending || !strategyId || (many && !combination)}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await attachRun({ runId, strategyId, combination: many ? Number(combination) : undefined });
              if (!r.ok) return setError(r.error);
              setDone({ id: strategyId, name: r.data.name });
            })
          }
        >
          {pending ? "Attaching" : "Attach"}
        </button>
      </div>
      <p className="hint">This replaces the strategy&apos;s backtest numbers and checks. Forward results stay.</p>
      {done && (
        <p className="text-[13px] text-dim" role="status">
          Attached to <Link href={`/app/strategies/${done.id}`} className="underline">{done.name}</Link>.
        </p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
