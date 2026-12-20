"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteStrategy, saveStrategy, type StrategyInput } from "@/app/actions";
import { DESK_METRICS, MARKETS, STAGES, type DeskMetrics, type Validation } from "@/lib/constants";
import { useOutput } from "./Output";
import { ErrorNote } from "./ui";

type Init = Omit<StrategyInput, "backtest" | "forward" | "validation"> & {
  backtest: DeskMetrics;
  forward: DeskMetrics;
  validation: Validation;
};

const toNum = (v: string): number | null => {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown) => (v == null ? "" : String(v));

function MetricInputs({ prefix, value, onChange }: { prefix: string; value: DeskMetrics; onChange: (m: DeskMetrics) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
      {DESK_METRICS.map((m) => (
        <label key={m.key} className="field">
          {m.label}
          {m.unit ? ` (${m.unit})` : ""}
          <input
            className="input num"
            inputMode="decimal"
            name={`${prefix}-${m.key}`}
            defaultValue={str(value[m.key])}
            onChange={(e) => onChange({ ...value, [m.key]: toNum(e.target.value), ...(m.key === "pf" ? { pfInfinite: false } : {}) })}
          />
        </label>
      ))}
    </div>
  );
}

export function StrategyForm({ init }: { init: Init }) {
  const router = useRouter();
  const { log } = useOutput();
  const [s, setS] = useState<Init>(init);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Init>(k: K, v: Init[K]) => setS((p) => ({ ...p, [k]: v }));
  const setV = <K extends keyof Validation>(k: K, v: Validation[K]) => setS((p) => ({ ...p, validation: { ...p.validation, [k]: v } }));

  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveStrategy(s as StrategyInput);
      if (!r.ok) return setError(r.error);
      log(`Saved strategy: ${s.name}`);
      if (!s.id) router.replace(`/app/strategies/${r.data.id}`);
      else router.refresh();
    });

  const remove = () => {
    if (!s.id || !confirm(`Delete "${s.name}" and its ledger? This cannot be undone.`)) return;
    start(async () => {
      const r = await deleteStrategy(s.id!);
      if (!r.ok) return setError(r.error);
      log(`Deleted strategy: ${s.name}`);
      router.replace("/app/strategies");
    });
  };

  const text = (k: "hypothesis" | "mechanism" | "rules" | "falsify" | "notes", label: string, rows = 3) => (
    <label className="field">
      {label}
      <textarea className="input" rows={rows} value={s[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
    </label>
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-5"
    >
      <section className="panel space-y-4">
        <h2 className="panel-title">Identity</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="field">
            Name
            <input className="input" required maxLength={120} value={s.name} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label className="field">
            Market
            <select className="input" value={s.market} onChange={(e) => set("market", e.target.value as Init["market"])}>
              {MARKETS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Stage
            <select className="input" value={s.stage} onChange={(e) => set("stage", e.target.value as Init["stage"])}>
              {STAGES.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Instruments
            <input className="input" placeholder="NIFTY weekly options, MNQ, BTCUSDT" value={s.instrument ?? ""} onChange={(e) => set("instrument", e.target.value)} />
          </label>
          <label className="field">
            Execution timeframe
            <input className="input" placeholder="5m" value={s.timeframe ?? ""} onChange={(e) => set("timeframe", e.target.value)} />
          </label>
          <label className="field">
            Prop account or firm
            <input className="input" value={s.account ?? ""} onChange={(e) => set("account", e.target.value)} />
          </label>
        </div>
      </section>

      <section className="panel space-y-4">
        <h2 className="panel-title">Hypothesis to falsification</h2>
        {text("hypothesis", "Hypothesis", 2)}
        {text("mechanism", "Mechanism: why should this edge exist?", 2)}
        {text("rules", "Exact rules: entry, exit, stop, target, sizing, session, costs, slippage", 4)}
        {text("falsify", "Falsification: which result kills it?", 2)}
      </section>

      <section className="panel">
        <h2 className="panel-title">Backtest metrics</h2>
        <MetricInputs prefix="bt" value={s.backtest} onChange={(m) => set("backtest", m)} />
        <p className="hint mt-3">Fill these from Metrics lab to keep the definitions consistent across strategies.</p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Validation evidence</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          {(
            [
              ["trials", "Combinations searched"],
              ["dsr", "DSR (0 to 1)"],
              ["pbo", "PBO (0 to 1)"],
              ["wfe", "Walk forward efficiency"],
              ["null", "Null percentile (%)"],
              ["top5", "Top 5 trades share (%)"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="field">
              {label}
              <input className="input num" inputMode="decimal" defaultValue={str(s.validation[k])} onChange={(e) => setV(k, toNum(e.target.value))} />
            </label>
          ))}
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <label className="field">
            Cost and slippage stress
            <select className="input" value={s.validation.cost ?? ""} onChange={(e) => setV("cost", e.target.value as Validation["cost"])}>
              <option value="">Not tested</option>
              <option value="pass">Edge survives</option>
              <option value="fail">Edge disappears</option>
            </select>
          </label>
          <label className="field">
            Cross market on a frozen copy
            <select className="input" value={s.validation.cross ?? ""} onChange={(e) => setV("cross", e.target.value as Validation["cross"])}>
              <option value="">Not tested</option>
              <option value="na">Not expected to transfer</option>
              <option value="pass">Holds</option>
              <option value="fail">Fails</option>
            </select>
          </label>
          <label className="field">
            Locked out of sample
            <select className="input" value={s.validation.oos ?? ""} onChange={(e) => setV("oos", e.target.value as Validation["oos"])}>
              <option value="">Not run</option>
              <option value="untouched">Run once, untouched</option>
              <option value="contaminated">Contaminated: not independent evidence</option>
            </select>
          </label>
        </div>
      </section>

      <section className="panel">
        <h2 className="panel-title">Forward results (paper or live)</h2>
        <MetricInputs prefix="fw" value={s.forward} onChange={(m) => set("forward", { ...m, since: s.forward.since })} />
        <label className="field mt-3 max-w-xs">
          Forward since
          <input className="input" type="date" value={s.forward.since ?? ""} onChange={(e) => set("forward", { ...s.forward, since: e.target.value })} />
        </label>
      </section>

      <section className="panel">
        {text("notes", "Notes", 3)}
      </section>

      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap gap-3">
        <button className="btn-primary" type="submit" disabled={pending}>
          {pending ? "Saving" : s.id ? "Save changes" : "Create strategy"}
        </button>
        {s.id && (
          <button className="btn-danger" type="button" onClick={remove} disabled={pending}>
            Delete strategy
          </button>
        )}
      </div>
    </form>
  );
}
