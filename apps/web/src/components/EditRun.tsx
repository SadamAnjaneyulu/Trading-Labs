"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { editRun } from "@/app/runActions";
import { gridSize } from "@/lib/research/grid";
import { changePrompt, choicesFor, COST_FIELDS, formOf, PARAM_NAMES, parseValues, sameVersions, showValues, sizeIdle, type EditForm, type EditPlan, type Params } from "@/lib/runEdit";
import { useAgentChat } from "./AgentChat";
import { ErrorNote } from "./ui";

const COSTS: Record<(typeof COST_FIELDS)[number], string> = { cost_per_contract: "Cost per contract, round trip", slippage_points: "Slippage per fill, points", fee_pct: "Fee per fill, % of value" };
const first = (v: Params[string]) => (Array.isArray(v) ? v[0] : v);

/** The rules of a stored test as a form. One value each is a new test; several values in a box is a search over them. */
export function EditRun({ runId, version, plan, heldFrom }: { runId: string; version?: number; plan: EditPlan; heldFrom: string | null }) {
  const router = useRouter();
  const [f, setF] = useState<EditForm>(() => formOf(plan));
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(plan.params).map(([k, v]) => [k, showValues(v)])));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (x: Partial<EditForm>) => setF((p) => ({ ...p, ...x }));
  const keys = Object.keys(plan.params);
  const isChoice = (k: string) => Boolean(choicesFor(k, plan.template));

  // Boxes hold what was typed, so a half written range is not thrown away. They are read on every change.
  const problems: Record<string, string> = {};
  const params: Params = { ...f.params };
  for (const k of keys) {
    if (isChoice(k) || sizeIdle(k, f.params)) continue;
    const r = parseValues(typed[k], first(plan.params[k]));
    if ("error" in r) problems[k] = r.error;
    else params[k] = r.values.length === 1 ? r.values[0] : r.values;
  }
  for (const k of keys) if (isChoice(k) && Array.isArray(params[k]) && !(params[k] as unknown[]).length) problems[k] = "Choose at least one.";
  const bad = Object.keys(problems).length > 0;
  const versions = gridSize(params), same = sameVersions(params), most = plan.code !== undefined ? 200 : 500;

  const toggle = (k: string, v: string | number | boolean) => {
    const now = f.params[k], all = Array.isArray(now) ? now : [now];
    const next = all.includes(v) ? all.filter((x) => x !== v) : [...all, v];
    const params = { ...f.params, [k]: next.length === 1 ? next[0] : next };
    set({ params });
    // A size of 0 belonged to no stop or no target, so it is not a value to start from.
    const size = k === "stop_type" ? "stop_value" : k === "target_type" ? "target_value" : null;
    if (size && !sizeIdle(size, params) && typed[size] === "0") setTyped((t) => ({ ...t, [size]: "" }));
  };
  const run = () =>
    start(async () => {
      setError(null);
      try {
        const r = await editRun({ runId, version, form: { ...f, params } });
        if (!r.ok) return setError(r.error);
        router.push(`/app/runs/${r.data.runId}`);
      } catch {
        setError("The app did not answer. If the test finished, it is under Runs.");
      }
    });

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (!bad) run(); }}>
      <section className="panel">
        <h2 className="panel-title">Rules</h2>
        {keys.length > 0 && <p className="hint -mt-2 mb-4">Type one value to test it. To search, type several, like <b className="font-mono">3, 5, 8</b> or <b className="font-mono">5 to 50 step 5</b>.</p>}
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          {keys.map((k) => {
            const choices = choicesFor(k, plan.template), name = plan.template ? (PARAM_NAMES[k] ?? k) : k;
            if (sizeIdle(k, f.params)) return null;
            if (choices) {
              const on = f.params[k], all = Array.isArray(on) ? on : [on];
              return (
                <fieldset key={k} className="field">
                  <legend className="mb-1.5">{name}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {choices.map(([v, label]) => (
                      <label key={String(v)} className="flex items-center gap-1.5 text-[14px] font-normal text-text">
                        <input type="checkbox" className="accent-[var(--color-accent)]" checked={all.includes(v)} onChange={() => toggle(k, v)} />{label}
                      </label>
                    ))}
                  </div>
                  {problems[k] && <span className="text-[12.5px] text-loss">{problems[k]}</span>}
                </fieldset>
              );
            }
            return (
              <label key={k} className="field">
                {name}
                <input className="input" value={typed[k]} aria-invalid={Boolean(problems[k])} onChange={(e) => setTyped((t) => ({ ...t, [k]: e.target.value }))} />
                {problems[k] && <span className="text-[12.5px] text-loss">{problems[k]}</span>}
              </label>
            );
          })}
        </div>
        {plan.code !== undefined && (
          <details className="mt-4" open={!keys.length}>
            <summary className="cursor-pointer text-[13px] text-dim">The code behind these rules</summary>
            <textarea className="input mt-2 font-mono !text-[12.5px]" rows={16} spellCheck={false} aria-label="Code" value={f.code} onChange={(e) => set({ code: e.target.value })} />
          </details>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">Instrument and dates</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <label className="field">Market<input className="input" value={f.market} onChange={(e) => set({ market: e.target.value })} /></label>
          <label className="field">Instrument<input className="input" value={f.symbol} onChange={(e) => set({ symbol: e.target.value })} /></label>
          <label className="field">Bar size<input className="input" value={f.timeframe} onChange={(e) => set({ timeframe: e.target.value })} /></label>
          <label className="field">From<input className="input" type="date" value={f.start} onChange={(e) => set({ start: e.target.value })} /></label>
          <label className="field">To<input className="input" type="date" value={f.end} onChange={(e) => set({ end: e.target.value })} /></label>
        </div>
        <p className="hint mt-3">
          {heldFrom ? `Days from ${heldFrom} are held back on ${plan.symbol}. A search never reads them.` : "The newest 30% of the days are held back for the last test."} An empty date uses all the data there is.
        </p>
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] text-dim">Costs</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            {COST_FIELDS.map((k) => (
              <label key={k} className="field">{COSTS[k]}<input className="input" inputMode="decimal" value={f[k]} onChange={(e) => set({ [k]: e.target.value })} /></label>
            ))}
          </div>
          <p className="hint mt-2">Leave these alone to keep the first test&apos;s costs. Another instrument gets its own.</p>
        </details>
      </section>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" className="btn-primary" disabled={pending || bad || versions > most}>
          {pending ? "Testing" : versions > 1 ? `Search ${versions.toLocaleString("en-US")} versions` : "Test this version"}
        </button>
        <p className="hint max-w-[62ch]" role="status">
          {bad ? "Fix the boxes marked in red first."
            : versions > most ? `That is ${versions.toLocaleString("en-US")} versions. One search here takes up to ${most}. Use fewer values, or ask the agent for a bulk run.`
            : versions > 1 ? `Shows every version, picks none, and counts as ${versions.toLocaleString("en-US")} tries.${same ? ` ${same} of them trade exactly like another one, because their stop or target size is not used.` : ""}`
            : "Runs every test in order and counts as one try. The old run stays as it is."}
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </form>
  );
}

/** For a change the form cannot make: the user writes it, and the agent tests it in a new chat that gets the rules but no result. */
export function ChangeInWords({ runId, label, plan, only }: { runId: string; label: string; plan: EditPlan | null; only: boolean }) {
  const { send } = useAgentChat();
  const router = useRouter();
  const [text, setText] = useState("");
  return (
    <section className="panel">
      <h2 className="panel-title">{only ? "Say what to change" : "Or say the change in words"}</h2>
      <label className="field">
        {only ? "This kind of run has no form. The agent runs it again with your change." : "For a new entry, exit or filter that has no box above."}
        <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Only enter after 10:00, and skip expiry days" />
      </label>
      <button type="button" className="btn mt-3" disabled={!text.trim()} onClick={() => { if (send(changePrompt(label, runId, plan, text), { fresh: true })) router.push("/app/assistant"); }}>
        Send to the agent
      </button>
    </section>
  );
}
