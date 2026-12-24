"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { runAllChecks } from "@/app/runActions";
import { ErrorNote } from "./ui";

/** Starts the gated tests on one version of this run. The user picks the version; none is picked for them. */
export function RunChecks({ runId, combinations, isEnd, count = combinations.length }: {
  runId: string; combinations: string[]; isEnd: string;
  /** Set for a bulk run, whose versions are too many to list: the user types the number of one. */
  count?: number;
}) {
  const router = useRouter();
  const [combination, setCombination] = useState("");
  const [date, setDate] = useState(isEnd);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const many = count > 1;
  const run = () =>
    start(async () => {
      setError(null);
      const r = await runAllChecks({ runId, combination: many ? Number(combination) : 1, isEnd: date });
      if (!r.ok) return setError(r.error);
      router.push(`/app/runs/${r.data.runId}`);
    });
  return (
    <section className="panel mb-4">
      <h2 className="panel-title">Run all tests</h2>
      <p className="hint mb-2">
        Backtest, look ahead, overfitting, walk forward, then doubled costs. It stops at the first fail. Days after the date stay closed for the final exam, which you start yourself.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {many && (
          <label className="field max-w-full">
            {combinations.length ? "Version to test" : `Version to test, 1 to ${count.toLocaleString("en-US")}`}
            {combinations.length ? <select className="input max-w-full" value={combination} onChange={(e) => setCombination(e.target.value)}>
              <option value="">Choose one</option>
              {combinations.map((c, i) => <option key={i} value={i + 1}>{`${i + 1}. ${c}`}</option>)}
            </select> : <input className="input" type="number" min={1} max={count} value={combination} onChange={(e) => setCombination(e.target.value)} />}
          </label>
        )}
        <label className="field">
          Test up to
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <button className="btn-primary" type="button" disabled={pending || !date || (many && !combination)} onClick={run}>
          {pending ? "Testing" : "Run all tests"}
        </button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
