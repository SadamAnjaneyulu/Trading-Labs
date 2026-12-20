"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteRuleSet, runFundedLab, saveRuleSet, type RulesInput } from "@/app/actions";
import type { FundedRun } from "@/lib/engine";
import { money, num, pct01 } from "@/lib/format";
import { useOutput } from "./Output";
import { ErrorNote } from "./ui";

type Row = { key: string; name: string; contracts: string; strategyId?: string; csv: string };
type RuleSet = { id: string; name: string; rules: unknown };

type RuleForm = Record<keyof RulesInput, string>;
const EMPTY: RuleForm = {
  size: "", target: "", max_drawdown: "", drawdown_type: "eod", trailing_lock: "", daily_loss_limit: "",
  daily_loss_mode: "cap", min_days: "", max_days: "", eval_fee: "", activation_fee: "",
};

const toForm = (r: RulesInput): RuleForm =>
  Object.fromEntries(Object.entries({ ...EMPTY, ...r }).map(([k, v]) => [k, v == null ? "" : String(v)])) as RuleForm;

function toRules(f: RuleForm): { rules?: RulesInput; error?: string } {
  const n = (v: string) => (v.trim() === "" ? null : Number(v));
  const req = (label: string, v: string) => {
    const x = n(v);
    if (x == null || !Number.isFinite(x) || x <= 0) throw new Error(`${label} must be a number above zero`);
    return x;
  };
  try {
    const opt = (label: string, v: string) => {
      const x = n(v);
      if (x != null && (!Number.isFinite(x) || x <= 0)) throw new Error(`${label} must be above zero or empty`);
      return x;
    };
    const int = (label: string, v: string, min: number) => {
      const x = n(v);
      if (x == null) return null;
      if (!Number.isInteger(x) || x < min) throw new Error(`${label} must be a whole number of at least ${min}`);
      return x;
    };
    const fee = (label: string, v: string) => {
      const x = n(v) ?? 0;
      if (!Number.isFinite(x) || x < 0) throw new Error(`${label} must be zero or more`);
      return x;
    };
    return {
      rules: {
        size: req("Account size", f.size),
        target: req("Profit target", f.target),
        max_drawdown: req("Max drawdown", f.max_drawdown),
        drawdown_type: f.drawdown_type === "static" ? "static" : "eod",
        trailing_lock: opt("Trailing stop balance", f.trailing_lock),
        daily_loss_limit: opt("Daily loss limit", f.daily_loss_limit),
        daily_loss_mode: f.daily_loss_mode === "fail" ? "fail" : "cap",
        min_days: int("Min trading days", f.min_days, 0) ?? 0,
        max_days: int("Max days", f.max_days, 1),
        eval_fee: fee("Evaluation fee", f.eval_fee),
        activation_fee: fee("Activation fee", f.activation_fee),
      },
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

let seq = 0;
const key = () => `r${++seq}`;

export function FundedClient({ sources, ruleSets }: { sources: { id: string; name: string }[]; ruleSets: RuleSet[] }) {
  const router = useRouter();
  const { log } = useOutput();
  const [rows, setRows] = useState<Row[]>([]);
  const [rf, setRf] = useState<RuleForm>(EMPTY);
  const [presetName, setPresetName] = useState("");
  const [nSims, setNSims] = useState("20000");
  const [oos, setOos] = useState("");
  const [block, setBlock] = useState("1");
  const [seed, setSeed] = useState("1");
  const [dpy, setDpy] = useState<252 | 365>(252);
  const [runs, setRuns] = useState<FundedRun[] | null>(null);
  const [meta, setMeta] = useState<{ n: number; maxDays: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const setR = (k: keyof RuleForm, v: string) => setRf((p) => ({ ...p, [k]: v }));
  const field = (k: keyof RuleForm, label: string) => (
    <label className="field">
      {label}
      <input className="input num" inputMode="decimal" value={rf[k]} onChange={(e) => setR(k, e.target.value)} />
    </label>
  );

  const run = () =>
    start(async () => {
      setErr(null);
      const { rules, error } = toRules(rf);
      if (error || !rules) return setErr(error ?? "Check the rules");
      if (!rows.length) return setErr("Add at least one trade list.");
      const lists = rows.map((r) => ({
        name: r.name.trim() || "Unnamed",
        contracts: Number(r.contracts),
        ...(r.strategyId ? { strategyId: r.strategyId } : { trades_csv: r.csv }),
      }));
      if (lists.some((l) => !(l.contracts > 0))) return setErr("Contracts must be above zero on every list.");
      const n = Math.min(100000, Math.max(100, Math.floor(Number(nSims) || 20000)));
      log(`Funded lab: ${lists.length} list(s), ${n.toLocaleString("en-US")} evaluations each, seed ${seed}${oos ? `, days from ${oos}` : ""}`);
      const t0 = performance.now();
      const r = await runFundedLab({
        lists, rules, n_sims: n, seed: Math.max(0, Math.floor(Number(seed) || 0)), block: Number(block),
        oos_start: oos || null, days_per_year: dpy, label: presetName || undefined,
      });
      if (!r.ok) {
        log(`  failed: ${r.error}`);
        return setErr(r.error);
      }
      setRuns(r.data.runs);
      setMeta({ n, maxDays: rules.max_days ?? null });
      for (const x of r.data.runs) {
        log(x.error ? `  ${x.name}: ${x.error}` : `  ${x.name}: pass ${pct01(x.pass_rate)}, cost per funded ${money(x.cost_per_funded)}, days to next funded ${num(x.days_to_funded, 1)}, drawdown fails ${pct01(x.fail_drawdown)}`);
      }
      for (const [name, k] of Object.entries(r.data.rejected_lines)) if (k > 0) log(`  ${name}: ${k} line(s) skipped as not date,pnl`);
      log(`Done in ${Math.round(performance.now() - t0)} ms.`);
    });

  const main = runs?.[0];
  return (
    <div className="space-y-5">
      <section className="panel">
        <h2 className="panel-title">Your trade lists</h2>
        <div className="mb-4 flex flex-wrap gap-2">
          <select
            className="input w-auto"
            value=""
            aria-label="Load a saved strategy"
            onChange={(e) => {
              const s = sources.find((x) => x.id === e.target.value);
              if (s) {
                setRows((r) => [...r, { key: key(), name: s.name, contracts: "1", strategyId: s.id, csv: "" }]);
                log(`Funded lab: loaded ${s.name}`);
              }
            }}
          >
            <option value="">{sources.length ? "Load a saved strategy" : "No saved strategy has a trade list yet"}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button className="btn" type="button" onClick={() => setRows((r) => [...r, { key: key(), name: `List ${r.length + 1}`, contracts: "1", csv: "" }])}>
            Paste a list
          </button>
          <button className="btn" type="button" onClick={() => { setRows([]); setRuns(null); }}>
            Clear
          </button>
        </div>
        {rows.length === 0 ? (
          <p className="text-dim">No trade lists yet. Load a saved strategy or paste date,pnl lines at one contract, after your commission and slippage.</p>
        ) : (
          <div className="space-y-3">
            {rows.map((r, i) => (
              <div key={r.key} className="grid gap-2 md:grid-cols-[14rem_7rem_1fr_auto] md:items-start">
                <input className="input" aria-label="List name" value={r.name} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input className="input num" aria-label="Contracts" inputMode="decimal" value={r.contracts} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, contracts: e.target.value } : x)))} />
                {r.strategyId ? (
                  <p className="py-2 text-[13px] text-dim">Uses the trade list stored on this strategy.</p>
                ) : (
                  <textarea className="input num h-20 text-[12px]" aria-label="Trades" placeholder="2025-01-02,250" value={r.csv} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, csv: e.target.value } : x)))} />
                )}
                <button className="btn-danger btn-sm" type="button" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <p className="hint mt-3">Contracts multiplies each list&apos;s P&amp;L. With more than one list, they are combined day by day on one account over the period they share, and each is also run alone.</p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Evaluation rules</h2>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <label className="field">
            Your saved rule sets
            <select
              className="input"
              value=""
              onChange={(e) => {
                const p = ruleSets.find((x) => x.id === e.target.value);
                if (p) {
                  setRf(toForm(p.rules as RulesInput));
                  setPresetName(p.name);
                  log(`Loaded rule set: ${p.name}`);
                }
              }}
            >
              <option value="">{ruleSets.length ? "Choose a rule set" : "No saved rule sets yet"}</option>
              {ruleSets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Save these rules as
            <input className="input" value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Firm, account and size" />
          </label>
          <button
            className="btn"
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const { rules, error } = toRules(rf);
                if (error || !rules) return setErr(error ?? "Check the rules");
                const r = await saveRuleSet(presetName, rules);
                if (!r.ok) return setErr(r.error);
                log(`Saved rule set: ${presetName}`);
                router.refresh();
              })
            }
          >
            Save rule set
          </button>
          {ruleSets.some((p) => p.name === presetName) && (
            <button
              className="btn-danger"
              type="button"
              onClick={() => {
                const p = ruleSets.find((x) => x.name === presetName);
                if (!p || !confirm(`Delete rule set "${p.name}"?`)) return;
                start(async () => {
                  await deleteRuleSet(p.id);
                  log(`Deleted rule set: ${p.name}`);
                  router.refresh();
                });
              }}
            >
              Delete rule set
            </button>
          )}
        </div>
        <p className="hint mb-3">Enter the numbers from your firm&apos;s current rule page. Nothing is filled in for you, because firm rules change.</p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {field("size", "Account size ($)")}
          {field("target", "Profit target ($)")}
          {field("max_drawdown", "Max drawdown ($)")}
          <label className="field">
            Drawdown type
            <select className="input" value={rf.drawdown_type} onChange={(e) => setR("drawdown_type", e.target.value)}>
              <option value="eod">Trailing, end of day</option>
              <option value="static">Static</option>
            </select>
          </label>
          {field("trailing_lock", "Trailing stops at balance ($, optional)")}
          {field("daily_loss_limit", "Daily loss limit ($, optional)")}
          <label className="field">
            When the daily limit is hit
            <select className="input" value={rf.daily_loss_mode} onChange={(e) => setR("daily_loss_mode", e.target.value)}>
              <option value="cap">The day stops at the limit</option>
              <option value="fail">The evaluation fails</option>
            </select>
          </label>
          {field("min_days", "Min days with trades")}
          {field("max_days", "Max days (empty = none, up to 1000)")}
          {field("eval_fee", "Evaluation fee ($)")}
          {field("activation_fee", "Activation fee ($)")}
        </div>
        <h3 className="mb-3 mt-6 text-[14px] font-semibold">Simulation</h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <label className="field">
            Simulated evaluations
            <input className="input num" inputMode="numeric" value={nSims} onChange={(e) => setNSims(e.target.value)} />
          </label>
          <label className="field">
            Use days from (out of sample start)
            <input className="input" type="date" value={oos} onChange={(e) => setOos(e.target.value)} />
          </label>
          <label className="field">
            Resampling
            <select className="input" value={block} onChange={(e) => setBlock(e.target.value)}>
              <option value="1">Single days</option>
              <option value="5">Blocks of 5 days</option>
              <option value="10">Blocks of 10 days</option>
              <option value="20">Blocks of 20 days</option>
            </select>
          </label>
          <label className="field">
            Calendar
            <select className="input" value={dpy} onChange={(e) => setDpy(Number(e.target.value) as 252 | 365)}>
              <option value={252}>Weekdays (exchanges)</option>
              <option value={365}>Every day (crypto)</option>
            </select>
          </label>
          <label className="field">
            Random seed
            <input className="input num" inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} />
          </label>
        </div>
        <button className="btn-primary mt-5" type="button" onClick={run} disabled={pending}>
          {pending ? "Running" : "Run evaluation"}
        </button>
        <p className="hint mt-3">
          Each simulated evaluation draws days from your history with replacement until it reaches the target after the minimum days with
          trades, breaches the drawdown or the daily limit, or runs out of days. Days without trades count as flat days. Blocks keep runs of
          good and bad days together. Drawdown is checked at the end of each day, so intraday trailing rules and consistency rules are not
          modelled yet.
        </p>
      </section>

      {err && <ErrorNote>{err}</ErrorNote>}

      {runs && meta && (
        <section aria-label="Results" className="space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-flame">Part 1: the evaluation</h2>
            <p className="hint">
              {meta.n.toLocaleString("en-US")} simulated evaluations per setup{meta.maxDays ? `, each to be passed within ${meta.maxDays} days` : ", no day limit (capped at 1000)"}.
            </p>
          </div>
          {main && !main.error && (
            <div className="panel grid gap-6 md:grid-cols-3">
              <div>
                <div className="text-[13px] text-mute">Pass rate</div>
                <div className="figure text-5xl font-semibold text-flame">{pct01(main.pass_rate)}</div>
                <div className="hint mt-1">
                  {main.name}, {main.contracts?.join(" + ")} contracts. Simulation range {pct01(main.pass_ci_low)} to {pct01(main.pass_ci_high)}.
                </div>
              </div>
              <div>
                <div className="text-[13px] text-mute">Cost per funded account</div>
                <div className="figure text-3xl font-semibold">{money(main.cost_per_funded)}</div>
                <div className="hint mt-1">{num(main.evals_per_funded, 1)} evaluations on average, plus activation</div>
              </div>
              <div>
                <div className="text-[13px] text-mute">Days to the next funded account</div>
                <div className="figure text-3xl font-semibold">{num(main.days_to_funded, 1)}</div>
                <div className="hint mt-1">median {num(main.median_days_to_funded, 0)}</div>
              </div>
            </div>
          )}
          <div className="overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="table">
              <thead>
                <tr>
                  <th>Setup</th>
                  <th className="text-right">Contracts</th>
                  <th>Days used</th>
                  <th className="text-right">Pass rate</th>
                  <th className="text-right">Simulation range</th>
                  <th className="text-right">Fail: drawdown</th>
                  <th className="text-right">Fail: daily limit</th>
                  <th className="text-right">Timed out</th>
                  <th className="text-right">Median days to pass</th>
                  <th className="text-right">Evaluations per funded</th>
                  <th className="text-right">Cost per funded</th>
                  <th className="text-right">Days to next funded</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r, i) =>
                  r.error ? (
                    <tr key={`${i}-${r.name}`}>
                      <td>{r.name}</td>
                      <td colSpan={11} className="text-loss">
                        {r.error}
                      </td>
                    </tr>
                  ) : (
                    <tr key={`${i}-${r.name}`}>
                      <td className="font-medium">{r.name}</td>
                      <td className="num">{r.contracts?.join(" + ")}</td>
                      <td className="text-dim">
                        {r.pool_days} ({r.pool_trading_days} with trades), {r.from} to {r.to}
                      </td>
                      <td className="num">{pct01(r.pass_rate)}</td>
                      <td className="num">
                        {pct01(r.pass_ci_low)} to {pct01(r.pass_ci_high)}
                      </td>
                      <td className="num">{pct01(r.fail_drawdown)}</td>
                      <td className="num">{pct01(r.fail_daily_limit)}</td>
                      <td className="num">{pct01(r.timed_out)}</td>
                      <td className="num">{num(r.median_days_to_pass, 0)}</td>
                      <td className="num">{num(r.evals_per_funded, 1)}</td>
                      <td className="num">{money(r.cost_per_funded)}</td>
                      <td className="num">
                        {num(r.days_to_funded, 1)} (median {num(r.median_days_to_funded, 0)})
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          <p className="hint">
            The simulation range is sampling error only: how precisely this many draws pin down the pass rate on this history, not how far the
            future can differ from it. If the trade lists come from the data you optimised on, these pass rates are in sample and will be
            optimistic; use the out of sample start date for an honest read.
          </p>
        </section>
      )}
    </div>
  );
}
