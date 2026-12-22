"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { attachRun, saveStrategy } from "@/app/actions";
import { MARKETS } from "@/lib/constants";
import { ErrorNote } from "./ui";

const NEW = "new";

/** Puts this run's numbers on a strategy, old or new. With several combinations the user says which one; none is picked for them. */
export function AttachRun({ runId, combinations, strategies, instrument, timeframe }: {
  runId: string; combinations: string[]; strategies: { id: string; name: string }[]; instrument: string; timeframe: string;
}) {
  const [strategyId, setStrategy] = useState("");
  const [combination, setCombination] = useState("");
  const [name, setName] = useState("");
  const [market, setMarket] = useState("");
  const [created, setCreated] = useState<{ id: string; name: string }[]>([]);
  const [done, setDone] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const many = combinations.length > 1;
  const fresh = strategyId === NEW;

  const attach = async () => {
    setError(null);
    let id = strategyId;
    if (fresh) {
      const made = await saveStrategy({
        name, market: market as (typeof MARKETS)[number], stage: "idea", instrument, timeframe, account: "",
        hypothesis: "", mechanism: "", rules: "", falsify: "", notes: "", backtest: {}, forward: {}, validation: {},
      });
      if (!made.ok) return setError(made.error);
      id = made.data.id;
      // Keep the new strategy selected, so trying again cannot make a second one.
      setCreated((c) => [...c, { id, name }]);
      setStrategy(id);
    }
    const r = await attachRun({ runId, strategyId: id, combination: many ? Number(combination) : undefined });
    if (!r.ok) return setError(r.error);
    setDone({ id, name: r.data.name });
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="field">
          Attach to strategy
          <select className="input" value={strategyId} onChange={(e) => { setStrategy(e.target.value); setDone(null); }}>
            <option value="">Choose a strategy</option>
            <option value={NEW}>New strategy from this run</option>
            {[...strategies, ...created.filter((c) => !strategies.some((s) => s.id === c.id))].map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        {fresh && (
          <>
            <label className="field">
              Name
              <input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              Market
              <select className="input" value={market} onChange={(e) => setMarket(e.target.value)}>
                <option value="">Choose a market</option>
                {MARKETS.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
          </>
        )}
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
          disabled={pending || !strategyId || (many && !combination) || (fresh && (!name.trim() || !market))}
          onClick={() => start(attach)}
        >
          {pending ? "Attaching" : "Attach"}
        </button>
      </div>
      <p className="hint">This replaces the strategy&apos;s backtest numbers and checks. Forward results stay.</p>
      {done && (
        <p className="text-[14.5px] text-dim" role="status">
          Attached to <Link href={`/app/strategies/${done.id}`} className="underline">{done.name}</Link>.
        </p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
