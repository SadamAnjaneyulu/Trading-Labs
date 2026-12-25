"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteRuleSet, runFundedLab, saveRuleSet, type PayoutInput, type RulesInput } from "@/app/actions";
import type { FundedRun } from "@/lib/engine";
import { cash, currencyFor } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { useOutput } from "./Output";
import { ErrorNote, Saved } from "./ui";

type Row = { key: string; name: string; contracts: string; strategyId?: string; csv: string };
type RuleSet = { id: string; name: string; rules: unknown };

// Phases and contract limits come only with a firm account (FirmAccounts), not from this hand entered form.
type RuleForm = Record<Exclude<keyof RulesInput, "phase2_target" | "size_tiers">, string>;
const EMPTY: RuleForm = {
  size: "", target: "", max_drawdown: "", drawdown_type: "eod", trailing_lock: "", daily_loss_limit: "",
  daily_loss_mode: "cap", min_days: "", max_days: "", eval_fee: "", activation_fee: "", monthly_fee: "",
  check_open_pnl: "false", excursion_order: "worst", consistency_pct: "",
};

type FirmOnly = "size_tiers" | "min_winning_days" | "winning_day_min" | "min_cycle_profit" | "payout_fraction" | "cycle_multiple" | "max_payout_steps" | "after_payout_floor" | "min_cycle_profit_steps" | "consistency_steps";
type PayoutForm = Record<Exclude<keyof PayoutInput, "close_after_max_payouts" | "n_accounts" | FirmOnly>, string> & { close_after_max_payouts: boolean };
const PAYOUT_EMPTY: PayoutForm = {
  size: "", max_drawdown: "", drawdown_type: "", trailing_lock: "", daily_loss_limit: "", horizon_days: "60",
  min_days_between: "", buffer: "", min_payout: "", max_payout: "", profit_split: "", max_payouts: "",
  close_after_max_payouts: false, consistency_pct: "",
};

function toPayout(f: PayoutForm, n: number): { payout?: PayoutInput; error?: string } {
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  try {
    const pos = (label: string, v: string) => {
      const x = num(v);
      if (x != null && (!Number.isFinite(x) || x <= 0)) throw new Error(`${label} must be above zero or empty`);
      return x;
    };
    const nonneg = (label: string, v: string) => {
      const x = num(v) ?? 0;
      if (!Number.isFinite(x) || x < 0) throw new Error(`${label} must be zero or more`);
      return x;
    };
    const int = (label: string, v: string, min: number, dflt: number | null) => {
      const x = num(v);
      if (x == null) return dflt;
      if (!Number.isInteger(x) || x < min) throw new Error(`${label} must be a whole number of at least ${min}`);
      return x;
    };
    const split = num(f.profit_split) ?? 100;
    if (!(split > 0 && split <= 100)) throw new Error("Profit split must be above 0% and at most 100%");
    const cons = pos("Payout consistency", f.consistency_pct);
    if (cons != null && cons > 100) throw new Error("Payout consistency must be at most 100%");
    return {
      payout: {
        size: pos("Funded account size", f.size),
        max_drawdown: pos("Funded max drawdown", f.max_drawdown),
        drawdown_type: f.drawdown_type === "" ? null : (f.drawdown_type as "eod" | "intraday" | "static"),
        trailing_lock: pos("Funded trailing stop balance", f.trailing_lock),
        daily_loss_limit: pos("Funded daily loss limit", f.daily_loss_limit),
        horizon_days: int("Days to simulate", f.horizon_days, 1, 60) as number,
        min_days_between: int("Days with trades between payouts", f.min_days_between, 0, 0) as number,
        buffer: nonneg("Buffer", f.buffer),
        min_payout: nonneg("Minimum payout", f.min_payout),
        max_payout: pos("Maximum payout", f.max_payout),
        profit_split: split / 100,
        max_payouts: int("Maximum payouts", f.max_payouts, 1, null),
        close_after_max_payouts: f.close_after_max_payouts,
        consistency_pct: cons,
        n_accounts: n,
      },
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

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
        drawdown_type: f.drawdown_type === "static" ? "static" : f.drawdown_type === "intraday" ? "intraday" : "eod",
        check_open_pnl: f.check_open_pnl === "true",
        excursion_order: f.excursion_order === "best" ? "best" : "worst",
        consistency_pct: (() => {
          const x = n(f.consistency_pct);
          if (x != null && !(x > 0 && x <= 100)) throw new Error("Consistency must be above 0% and at most 100%");
          return x;
        })(),
        trailing_lock: opt("Trailing stop balance", f.trailing_lock),
        daily_loss_limit: opt("Daily loss limit", f.daily_loss_limit),
        daily_loss_mode: f.daily_loss_mode === "fail" ? "fail" : "cap",
        min_days: int("Min trading days", f.min_days, 0) ?? 0,
        max_days: int("Max days", f.max_days, 1),
        eval_fee: fee("Evaluation fee", f.eval_fee),
        activation_fee: fee("Activation fee", f.activation_fee),
        monthly_fee: fee("Monthly fee", f.monthly_fee),
      },
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

let seq = 0;
const key = () => `r${++seq}`;

export function FundedClient({ sources, ruleSets, initial }: {
  sources: { id: string; name: string; market: string }[]; ruleSets: RuleSet[];
  initial?: { rows: { strategyId: string; name: string; contracts: string }[]; cutoff: string; days: 252 | 365 };
}) {
  const router = useRouter();
  const { log } = useOutput();
  const [rows, setRows] = useState<Row[]>(() =>
    initial?.rows.map((r) => ({ ...r, key: r.strategyId, csv: "" })) ?? []);
  const currency = currencyFor(sources.find(s => rows.some(r => r.strategyId === s.id))?.market ?? "");
  const money = (amount: number | null | undefined) => cash(currency, amount);
  const [rf, setRf] = useState<RuleForm>(EMPTY);
  const [presetName, setPresetName] = useState("");
  const [nSims, setNSims] = useState("20000");
  const [oos, setOos] = useState(initial?.cutoff ?? "");
  const [block, setBlock] = useState("1");
  const [seed, setSeed] = useState("1");
  const [dpy, setDpy] = useState<252 | 365>(initial?.days ?? 252);
  const [runs, setRuns] = useState<FundedRun[] | null>(null);
  const [payOn, setPayOn] = useState(false);
  const [pf, setPf] = useState<PayoutForm>(PAYOUT_EMPTY);
  const setP = (k: keyof PayoutForm, v: string | boolean) => {
    setErr(null);
    setPf((p) => ({ ...p, [k]: v }));
  };
  const pfield = (k: Exclude<keyof PayoutForm, "close_after_max_payouts">, label: string) => (
    <label className="field">
      {label.replace("$", currency)}
      <input className="input num" inputMode="decimal" value={pf[k]} onChange={(e) => setP(k, e.target.value)} />
    </label>
  );
  const [meta, setMeta] = useState<{ n: number; maxDays: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const editRows: typeof setRows = (f) => {
    setErr(null);
    setRuns(null);
    setRows(f);
  };
  const [rsErr, setRsErr] = useState<string | null>(null);
  const [rsMsg, setRsMsg] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [pending, start] = useTransition();

  const setR = (k: keyof RuleForm, v: string) => {
    setErr(null);
    setRf((p) => ({ ...p, [k]: v }));
  };
  const field = (k: keyof RuleForm, label: string) => (
    <label className="field">
      {label.replace("$", currency)}
      <input className="input num" inputMode="decimal" value={rf[k]} onChange={(e) => setR(k, e.target.value)} />
    </label>
  );

  const run = () =>
    start(async () => {
      setErr(null);
      if (initial && oos < initial.cutoff) return setErr("Use a date on or after the sizing cutoff to exclude calibration trades.");
      if (!rows.length) return setErr("Add at least one trade list: a saved strategy or a pasted list.");
      const { rules, error } = toRules(rf);
      if (error || !rules) return setErr(error ?? "Check the rules");
      const lists = rows.map((r) => ({
        name: r.name.trim() || "Unnamed",
        contracts: Number(r.contracts),
        ...(r.strategyId ? { strategyId: r.strategyId } : { trades_csv: r.csv }),
      }));
      if (lists.some((l) => !(l.contracts > 0))) return setErr("Contracts must be above zero on every list.");
      const n = Math.min(100000, Math.max(100, Math.floor(Number(nSims) || 20000)));
      let payout: PayoutInput | null = null;
      if (payOn) {
        const p = toPayout(pf, n);
        if (p.error || !p.payout) return setErr(p.error ?? "Check the payout rules");
        payout = p.payout;
      }
      log(`Prop sim: ${lists.length} list(s), ${n.toLocaleString("en-US")} evaluations each, seed ${seed}${oos ? `, days from ${oos}` : ""}`);
      const t0 = performance.now();
      const r = await runFundedLab({
        lists, rules, n_sims: n, seed: Math.max(0, Math.floor(Number(seed) || 0)), block: Number(block),
        oos_start: oos || null, days_per_year: dpy, label: presetName || undefined, payout,
      });
      if (!r.ok) {
        log(`  failed: ${r.error}`);
        return setErr(r.error);
      }
      setRuns(r.data.runs);
      setMeta({ n, maxDays: rules.max_days ?? null });
      for (const x of r.data.runs) {
        log(x.error ? `  ${x.name}: ${x.error}` : `  ${x.name}: pass ${pct01(x.pass_rate)}, cost per funded ${money(x.cost_per_funded)}, days to next funded ${num(x.days_to_funded, 1)}, drawdown fails ${pct01(x.fail_drawdown)}`);
        if (x.funded) log(`    funded: payout chance ${pct01(x.funded.prob_any_payout)}, mean paid to you ${money(x.funded.mean_trader_total)}, net per funded ${money(x.funded.net_per_funded)}`);
      }
      for (const [name, k] of Object.entries(r.data.rejected_lines)) if (k > 0) log(`  ${name}: ${k} line(s) skipped as not date,pnl`);
      log(`Done in ${Math.round(performance.now() - t0)} ms.`);
    });

  const main = runs?.[0];
  return (
    <div className="space-y-5">
      <fieldset className="min-w-0 space-y-5" disabled={pending} onChange={() => setRuns(null)}>
      <section className="panel">
        <h2 className="panel-title">Your trade lists</h2>
        <p className="hint mb-3">All rules, fees and pasted P&amp;L must be in {currency}. One unit multiplies the saved trade size by one.</p>
        <div className="mb-4 flex flex-wrap gap-2">
          <select
            className="input w-auto"
            value=""
            aria-label="Load a saved strategy"
            onChange={(e) => {
              const s = sources.find((x) => x.id === e.target.value);
              if (s) {
                editRows((r) => [...r, { key: key(), name: s.name, contracts: "1", strategyId: s.id, csv: "" }]);
                log(`Prop sim: added ${s.name}`);
              }
            }}
          >
            <option value="">{sources.length ? "Add a saved strategy" : "No saved strategy has a trade list yet"}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {currencyFor(s.market)}
              </option>
            ))}
          </select>
          <button className="btn" type="button" onClick={() => editRows((r) => [...r, { key: key(), name: `List ${r.length + 1}`, contracts: "1", csv: "" }])}>
            Paste a trade list
          </button>
          {rows.length > 0 && (
            <button className="btn-ghost" type="button" onClick={() => { editRows([]); setRuns(null); setMeta(null); }}>
              Remove all
            </button>
          )}
        </div>
        {rows.length === 0 ? (
          <p className="leading-relaxed text-dim">
            No trade lists added. Add a saved strategy, or paste date,pnl lines for one contract after commission and slippage.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="hidden gap-2 text-[14px] font-medium text-mute md:grid md:grid-cols-[14rem_7rem_1fr_auto]" aria-hidden>
              <span>Name</span>
              <span>Contracts</span>
              <span>Trade list</span>
              <span />
            </div>
            {rows.map((r, i) => (
              <div key={r.key} className="grid gap-2 md:grid-cols-[14rem_7rem_1fr_auto] md:items-start">
                <input className="input" aria-label="List name" value={r.name} onChange={(e) => editRows((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input className="input num" aria-label="Contracts" inputMode="decimal" value={r.contracts} onChange={(e) => editRows((rs) => rs.map((x, j) => (j === i ? { ...x, contracts: e.target.value } : x)))} />
                {r.strategyId ? (
                  <p className="py-2 text-[14.5px] text-dim">Uses the trade list stored on this strategy.</p>
                ) : (
                  <textarea className="input num h-20 text-[14px]" aria-label="Trades" placeholder="2025-01-02,250" value={r.csv} onChange={(e) => editRows((rs) => rs.map((x, j) => (j === i ? { ...x, csv: e.target.value } : x)))} />
                )}
                <button className="btn-ghost btn-sm md:mt-1" type="button" aria-label={`Remove ${r.name || "this list"}`} onClick={() => editRows((rs) => rs.filter((_, j) => j !== i))}>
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
              value={ruleSets.find((x) => x.name === presetName.trim())?.id ?? ""}
              onChange={(e) => {
                const p = ruleSets.find((x) => x.id === e.target.value);
                if (p) {
                  setRf(toForm(p.rules as RulesInput));
                  setPresetName(p.name);
                  setConfirmDel(false);
                  setRsErr(null);
                  setRsMsg(`Loaded ${p.name}`);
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
            <input
              className="input"
              value={presetName}
              onChange={(e) => {
                setPresetName(e.target.value);
                setConfirmDel(false);
                setRsMsg(null);
              }}
              placeholder="Firm, account and size"
            />
          </label>
          <button
            className="btn"
            type="button"
            disabled={pending || !presetName.trim()}
            onClick={() =>
              start(async () => {
                setRsErr(null);
                setRsMsg(null);
                const { rules, error } = toRules(rf);
                if (error || !rules) return setRsErr(error ?? "Check the rules");
                const r = await saveRuleSet(presetName, rules);
                if (!r.ok) return setRsErr(r.error);
                setRsMsg(`Saved ${presetName.trim()}`);
                log(`Saved rule set: ${presetName}`);
                router.refresh();
              })
            }
          >
            Save rule set
          </button>
          {ruleSets.some((p) => p.name === presetName) &&
            (confirmDel ? (
              <span className="flex items-center gap-2">
                <button
                  className="btn-danger"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    const p = ruleSets.find((x) => x.name === presetName);
                    if (!p) return;
                    start(async () => {
                      setRsErr(null);
                      const r = await deleteRuleSet(p.id);
                      setConfirmDel(false);
                      if (!r.ok) return setRsErr(r.error);
                      setRsMsg(`Deleted ${p.name}`);
                      log(`Deleted rule set: ${p.name}`);
                      router.refresh();
                    });
                  }}
                >
                  Delete for good
                </button>
                <button className="btn-ghost" type="button" onClick={() => setConfirmDel(false)}>
                  Keep it
                </button>
              </span>
            ) : (
              <button className="btn-ghost" type="button" onClick={() => setConfirmDel(true)}>
                Delete rule set
              </button>
            ))}
          {rsMsg && <Saved>{rsMsg}</Saved>}
        </div>
        {rsErr && <div className="mb-4"><ErrorNote>{rsErr}</ErrorNote></div>}
        <p className="hint mb-3">Enter the numbers from your firm&apos;s current rule page. Nothing is filled in for you, because firm rules change.</p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {field("size", "Account size ($)")}
          {field("target", "Profit target ($)")}
          {field("max_drawdown", "Max drawdown ($)")}
          <label className="field">
            Drawdown type
            <select className="input" value={rf.drawdown_type} onChange={(e) => setR("drawdown_type", e.target.value)}>
              <option value="eod">Trailing, end of day</option>
              <option value="intraday">Trailing, intraday (needs MAE and MFE)</option>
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
          {field("monthly_fee", "Monthly fee ($, every 21 trading days)")}
          {field("consistency_pct", "Consistency: best day at most (% of profit, optional)")}
          <label className="field">
            Check drawdown on open losses
            <select className="input" value={rf.check_open_pnl} onChange={(e) => setR("check_open_pnl", e.target.value)}>
              <option value="false">No, closed trades only</option>
              <option value="true">Yes, each trade&apos;s MAE (needs MAE and MFE)</option>
            </select>
          </label>
          <label className="field">
            Inside a trade, when the order of high and low is unknown
            <select className="input" value={rf.excursion_order} onChange={(e) => setR("excursion_order", e.target.value)}>
              <option value="worst">Assume the worst order (high first)</option>
              <option value="best">Assume the best order (low first)</option>
            </select>
          </label>
        </div>
        <p className="hint mt-2">
          Intraday drawdown and open loss checks need MAE and MFE on every trade: columns named mae and mfe in a header (date,pnl,mae,mfe), or a four column file with no header. MAE is the worst open
          P&amp;L (zero or below) and MFE is the best (zero or above). Trades are replayed in time order; overlap between trades is not known
          from a trade list, so open losses of trades held at the same time are not added together.
        </p>
        <h3 className="mb-2 mt-6 text-[15px] font-semibold">Part 2: the funded account</h3>
        <label className="flex items-center gap-2 text-[15px] text-dim">
          <input type="checkbox" checked={payOn} onChange={(e) => setPayOn(e.target.checked)} /> Also simulate payouts from the funded account
        </label>
        {payOn && (
          <>
            <p className="hint mb-3 mt-2">Empty account fields copy the evaluation&apos;s. Payout rules differ by firm; enter them from its current rule page.</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {pfield("size", "Funded account size ($)")}
              {pfield("max_drawdown", "Funded max drawdown ($)")}
              <label className="field">
                Funded drawdown type
                <select className="input" value={pf.drawdown_type} onChange={(e) => setP("drawdown_type", e.target.value)}>
                  <option value="">Same as evaluation</option>
                  <option value="eod">Trailing, end of day</option>
                  <option value="intraday">Trailing, intraday</option>
                  <option value="static">Static</option>
                </select>
              </label>
              {pfield("trailing_lock", "Funded trailing stops at ($)")}
              {pfield("daily_loss_limit", "Funded daily loss limit ($)")}
              {pfield("horizon_days", "Days to simulate after funding")}
              {pfield("min_days_between", "Days with trades between payouts")}
              {pfield("buffer", "Balance kept above size after payout ($)")}
              {pfield("min_payout", "Minimum payout ($)")}
              {pfield("max_payout", "Maximum single payout ($, optional)")}
              {pfield("profit_split", "Your profit split (%, default 100)")}
              {pfield("max_payouts", "Maximum number of payouts (optional)")}
              {pfield("consistency_pct", "Payout consistency: best day at most (%)")}
              <label className="flex items-center gap-2 pt-6 text-[14.5px] text-dim">
                <input type="checkbox" checked={pf.close_after_max_payouts} onChange={(e) => setP("close_after_max_payouts", e.target.checked)} />
                Firm closes the account after the last payout
              </label>
            </div>
            <p className="hint mt-2">
              After each day, a payout is taken when the days with trades since the last one, the buffer, the minimum and the consistency rule all
              allow it: the amount is everything above size plus buffer, capped at the maximum. The drawdown threshold does not move down after a
              payout.
            </p>
          </>
        )}
        <h3 className="mb-3 mt-6 text-[15px] font-semibold">Simulation</h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <label className="field">
            Simulated evaluations
            <input className="input num" inputMode="numeric" value={nSims} onChange={(e) => setNSims(e.target.value)} />
          </label>
          <label className="field">
            Use days from (out of sample start)
            <input className="input" type="date" min={initial?.cutoff} value={oos} onChange={(e) => setOos(e.target.value)} />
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
          trades, breaches the drawdown or the daily limit, or runs out of days. Days without trades count as flat days, and blocks keep
          runs of good and bad days together. End of day drawdown is checked at each close. Intraday trailing drawdown and open P&amp;L
          checks replay each trade&apos;s worst and best open P&amp;L, so they need MAE and MFE on every trade.
        </p>
      </section>

      </fieldset>
      {err && <ErrorNote>{err}</ErrorNote>}

      {runs && meta && (
        <section aria-label="Results" className="space-y-5">
          <div>
            <h2 className="text-[17px] font-semibold">Part 1: the evaluation</h2>
            <p className="hint">
              {meta.n.toLocaleString("en-US")} simulated evaluations per setup{meta.maxDays ? `, each to be passed within ${meta.maxDays} days` : ", no day limit (capped at 1000)"}.
            </p>
          </div>
          {main && !main.error && (
            <div className="panel grid gap-6 md:grid-cols-3">
              <div>
                <div className="text-[14.5px] text-mute">Pass rate</div>
                <div className="figure text-[44px] font-medium leading-none text-accent">{pct01(main.pass_rate)}</div>
                <div className="hint mt-1">
                  {main.name}, {main.contracts?.join(" + ")} {main.contracts?.length === 1 && main.contracts[0] === 1 ? "contract" : "contracts"}. Simulation range {pct01(main.pass_ci_low)} to {pct01(main.pass_ci_high)}.
                </div>
              </div>
              <div>
                <div className="text-[14.5px] text-mute">Cost per funded account</div>
                <div className="figure text-3xl font-semibold">{money(main.cost_per_funded)}</div>
                <div className="hint mt-1">{num(main.evals_per_funded, 1)} evaluations on average, plus activation</div>
              </div>
              <div>
                <div className="text-[14.5px] text-mute">Days to the next funded account</div>
                <div className="figure text-3xl font-semibold">{num(main.days_to_funded, 1)}</div>
                <div className="hint mt-1">median {num(main.median_days_to_funded, 0)}</div>
              </div>
            </div>
          )}
          <div className="table-wrap">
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
          {runs.filter((r) => r.sizes).map((r) => (
            <div key={`sizes-${r.name}`}>
              <h3 className="mb-2 font-semibold">What trade size does · {r.name}</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Trade size</th>
                      <th className="text-right">Pass rate</th>
                      <th className="text-right">Pass rate with no edge</th>
                      <th className="text-right">Median days to pass</th>
                      <th className="text-right">Fail: drawdown</th>
                      <th className="text-right">Timed out</th>
                      <th className="text-right">Cost per funded</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.sizes!.map((s) => (
                      <tr key={s.size}>
                        <td className="num">{s.size === 1 ? "As entered" : `${s.size} times`}</td>
                        <td className="num text-right">{pct01(s.pass_rate)}</td>
                        <td className="num text-right">{pct01(s.no_edge_pass_rate)}</td>
                        <td className="num text-right">{num(s.median_days_to_pass, 0)}</td>
                        <td className="num text-right">{pct01(s.fail_drawdown)}</td>
                        <td className="num text-right">{pct01(s.timed_out)}</td>
                        <td className="num text-right">{money(s.cost_per_funded)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint mt-1">
                No edge keeps the same ups and downs with the average set to zero. A pass rate close to it comes from size and luck, not from the strategy.
              </p>
            </div>
          ))}

          {runs.some((r) => r.funded) && (
            <>
              <h2 className="pt-2 text-[17px] font-semibold">Part 2: the funded account</h2>
              {main?.funded?.payout_reach && (
                <div className="panel space-y-3">
                  <h3 className="font-semibold">Payout milestones · {main.name}</h3>
                  <div className="grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
                    {main.funded.payout_reach.map((chance, i) => (
                      <div key={i}>
                        <div className="hint">Payout {i + 1}</div>
                        <div className="figure my-1 text-xl">{pct01(chance)}</div>
                        <div className="h-1.5 bg-raise"><div className="h-full bg-accent" style={{ width: pct01(chance, 3) }} /></div>
                      </div>
                    ))}
                  </div>
                  <p className="hint">Share of all simulated funded accounts reaching each payout within the horizon.
                    {" "}<span className="text-loss">{pct01(main.funded.breached_before_payout)} breached before any payout.</span>
                    {" "}The chance of at least one payout has a 95% simulation interval of {pct01(main.funded.prob_any_payout_ci_low)} to {pct01(main.funded.prob_any_payout_ci_high)}.
                  </p>
                </div>
              )}
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Setup</th>
                      <th className="text-right">Chance of a payout</th>
                      <th className="text-right">Payouts per account</th>
                      <th className="text-right">Paid to you, mean</th>
                      <th className="text-right">Median</th>
                      <th className="text-right">90th percentile</th>
                      <th className="text-right">Days to first payout</th>
                      <th className="text-right">Breached</th>
                      <th className="text-right">Net per funded account</th>
                      <th className="text-right">Paid per unit of fees</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r, i) =>
                      r.funded ? (
                        <tr key={`f${i}-${r.name}`}>
                          <td className="font-medium">{r.name}</td>
                          <td className="num">{pct01(r.funded.prob_any_payout)}</td>
                          <td className="num">{num(r.funded.mean_payouts, 2)}</td>
                          <td className="num">{money(r.funded.mean_trader_total)}</td>
                          <td className="num">{money(r.funded.median_trader_total)}</td>
                          <td className="num">{money(r.funded.p90_trader_total)}</td>
                          <td className="num">{num(r.funded.mean_days_to_first_payout, 1)} (median {num(r.funded.median_days_to_first_payout, 0)})</td>
                          <td className="num">{pct01(r.funded.breached)}</td>
                          <td className={`num ${(r.funded.net_per_funded ?? 0) >= 0 ? "text-gain" : "text-loss"}`}>{money(r.funded.net_per_funded)}</td>
                          <td className="num">{num(r.funded.net_per_eval_dollar, 2)}</td>
                        </tr>
                      ) : null,
                    )}
                  </tbody>
                </table>
              </div>
              <p className="hint">
                Net per funded account is the mean paid to you minus the evaluation cost per funded account from Part 1. Every simulated account is
                counted, including the ones that never paid.
              </p>
            </>
          )}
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
