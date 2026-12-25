"use client";

import { useMemo, useState, useTransition } from "react";
import { runAccountSim, runTodayPick } from "@/app/actions";
import type { FundedRun, TodayResult } from "@/lib/engine";
import type { RuleWatch } from "@/lib/propFirms/watch";
import { ACCOUNTS, CHECKED, FIRMS, NOT_ADDED, firmById, type Account } from "@/lib/propFirms/catalog";
import { withChanges, type RuleValue } from "@/lib/propFirms/overrides";
import type { Field } from "@/lib/propFirms/reader";
import { cash, currencyFor } from "@/lib/propDesk";
import { niceDay, num, pct01 } from "@/lib/format";
import { clockTime, sharedDays } from "@/lib/examLists";
import type { ExamSource } from "@/lib/examSources";
import { ErrorNote } from "./ui";

type Row = { key: string; name: string; contracts: string; minis: string; strategyId?: string; examId?: string; csv: string };
type Fees = Record<"eval_fee" | "activation_fee" | "monthly_fee", string>;

const FIRST = "topstep-combine-50K";
const usd = (x: number | null | undefined) => cash("USD", x == null ? x : Math.round(x));
const feesOf = (a: Account): Fees => ({
  eval_fee: a.fees.eval_fee?.toString() ?? "", activation_fee: a.fees.activation_fee?.toString() ?? "", monthly_fee: a.fees.monthly_fee?.toString() ?? "",
});

const DRAWDOWN = { eod: "trails the best closing balance", intraday: "trails the best open balance during the day", static: "fixed" };
const DLL_END = { cap: "ends the day", fail: "fails the account", fail_below_start: "ends the day, and fails the account if it is then below its start" };

const dailyLimit = (a: Account) => a.rules.daily_loss_limit ?? a.rules.size_tiers[0]?.daily_loss_limit ?? null;
const contracts = (a: Account) => [...new Set(a.rules.size_tiers.map((t) => t.minis))].join(" to ");
/** "$1,500 for the first payout, then $1,250" from a per payout list. */
const byPayout = (xs: number[], show: (x: number) => string) =>
  xs.filter((x, i) => i === 0 || x !== xs[i - 1]).map((x, i) => (i ? show(x) : `${show(x)} for the first payout`)).join(", then ");

function maxLoss(a: Account): string {
  const r = a.rules, base = a.plan === "Two step challenge" ? 0 : r.size;
  const lock = r.trailing_lock ? `, stops moving at ${r.trailing_lock === base ? "the starting balance" : `${usd(r.trailing_lock - base)} above the start`}` : "";
  return `${usd(r.max_drawdown)}, ${DRAWDOWN[r.drawdown_type]}${lock}`;
}

function facts(a: Account): [string, string][] {
  const r = a.rules, p = a.payout;
  const dll = dailyLimit(a);
  const later = r.size_tiers.some((t) => t.daily_loss_limit != null && t.daily_loss_limit >= r.size);
  const daily: [string, string] = ["Daily loss limit",
    dll ? `${usd(dll)}, ${DLL_END[r.daily_loss_mode ?? "cap"]}${later ? "; it goes away once you are far enough ahead" : ""}` : "None"];
  const size: [string, string] = ["Contracts", `${contracts(a)} mini (ten micros count as one mini)`];
  if (a.instant) {
    const share = p?.consistency_steps ? byPayout(p.consistency_steps, (x) => `${x}%`) : p?.consistency_pct ? `${p.consistency_pct}%` : null;
    return [
      ["Evaluation", "None. You are funded from the first day"],
      ["Most you can lose", maxLoss(a)],
      daily,
      ["Profit before a payout", p?.min_cycle_profit_steps ? byPayout(p.min_cycle_profit_steps, usd) : "No set amount"],
      ["Consistency", share ? `Best day at most ${share} of the profit` : "None"],
      size,
    ];
  }
  return [
    ["Profit target", usd(r.target) + (r.phase2_target ? `, then ${usd(r.phase2_target)} in round two` : "")],
    ["Most you can lose", maxLoss(a)],
    daily,
    ["Consistency", r.consistency_pct ? `Best day at most ${r.consistency_pct}% of the profit` : "None"],
    ["Trading days", `${r.min_days ? `At least ${r.min_days}` : "No minimum"}${r.max_days ? `, at most ${r.max_days}` : ""}`],
    size,
  ];
}

function payoutLine(a: Account): string {
  const p = a.payout;
  if (!p) return "Funded payouts are not simulated for this account.";
  const parts = [`you keep ${Math.round(p.profit_split * 100)}%`];
  if (p.min_winning_days) parts.push(`${p.min_winning_days} winning days of ${usd(p.winning_day_min)} or more between payouts`);
  if (p.min_days_between) parts.push(`${p.min_days_between} trading days between payouts`);
  if (p.consistency_pct && !a.instant) parts.push(`best day at most ${p.consistency_pct}% of a payout's profit`);
  if (p.buffer) parts.push(`keep ${usd(p.buffer)} of profit in the account`);
  if (p.min_payout) parts.push(`at least ${usd(p.min_payout)} each`);
  if (p.max_payout) parts.push(`at most ${usd(p.max_payout)} each`);
  if (p.max_payout_steps) parts.push(`limits from ${usd(p.max_payout_steps[0])} rising to ${usd(p.max_payout_steps[p.max_payout_steps.length - 1])}`);
  if (p.max_payouts) parts.push(`${p.max_payouts} payouts in all`);
  if (p.drawdown_type && p.drawdown_type !== a.rules.drawdown_type) parts.push(`the loss limit then ${DRAWDOWN[p.drawdown_type]}`);
  return `Funded account: ${parts.join(", ")}.`;
}

const FIELD_NAMES: Record<Field, string> = {
  target: "profit target", max_drawdown: "most you can lose", daily_loss_limit: "daily loss limit",
  consistency_pct: "consistency", min_days: "minimum days", minis: "contracts", eval_fee: "price",
};
const fieldValue = (f: Field, v: number) => (f === "consistency_pct" ? (v ? `${v}%` : "none") : f === "min_days" || f === "minis" ? String(v) : v ? usd(v) : "none");

/** What the daily check has changed for this account, and which of its rules it can follow at all. */
function AutoRules({ account, values }: { account: Account; values: (RuleValue & { url: string })[] }) {
  const mine = values.filter((v) => v.accountId === account.id);
  const changed = mine.filter((v) => v.value != null);
  return (
    <>
      {changed.length > 0 && (
        <ul className="mb-2 list-disc rounded-[var(--r-ctl)] border border-caution/35 px-4 py-2.5 pl-9 text-[15px] text-caution">
          {changed.map((v) => (
            <li key={v.field}>
              Changed by itself on {v.changedAt}: {FIELD_NAMES[v.field]} was {fieldValue(v.field, v.base)}, now {fieldValue(v.field, v.value!)}.{" "}
              <a className="underline" href={v.url} target="_blank" rel="noreferrer">Check the firm&apos;s page</a>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        {mine.length
          ? `The daily check updates these by itself: ${mine.map((v) => FIELD_NAMES[v.field]).join(", ")}. Other rules here change only when they are reviewed.`
          : "The daily check cannot update any of this account's rules by itself yet. They change only when they are reviewed."}
      </p>
    </>
  );
}

/** Every firm's account of one size side by side, so the differences show. */
function Compare({ accounts, account, onPick }: { accounts: Account[]; account: Account; onPick: (a: Account) => void }) {
  const [botsOnly, setBotsOnly] = useState(false);
  const rows = accounts.filter((a) => a.size === account.size && (!botsOnly || firmById(a.firm)!.bots.status === "conditions"));
  const BOTS = { conditions: "Allowed", ask: "Ask first", banned: "Banned" };
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-[15px] font-semibold">Compare every firm at {account.size}</summary>
      <label className="mt-2 flex items-center gap-2 text-[14.5px]">
        <input type="checkbox" checked={botsOnly} onChange={(e) => setBotsOnly(e.target.checked)} />
        Only firms that allow bots
      </label>
      <div className="table-wrap mt-2">
        <table className="table">
          <thead>
            <tr><th>Firm and plan</th><th>Target</th><th>Most you can lose</th><th>Daily limit</th><th>Best day</th><th>Min days</th><th>Contracts</th><th>Bots</th><th>Price</th></tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const r = a.rules, bots = firmById(a.firm)!.bots.status, dll = dailyLimit(a);
              const price = a.fees.monthly_fee ? `${usd(a.fees.monthly_fee)} a month` : a.fees.eval_fee ? usd(a.fees.eval_fee) : "";
              return (
                <tr key={a.id} aria-selected={a.id === account.id} className={a.id === account.id ? "font-semibold" : ""}>
                  <td><button type="button" className="text-left underline" onClick={() => onPick(a)}>{firmById(a.firm)!.name}, {a.plan}</button></td>
                  <td className="num">{a.instant ? "Instant" : usd(r.target)}</td>
                  <td className="num">{usd(r.max_drawdown)} {({ eod: "closing", intraday: "intraday", static: "fixed" })[r.drawdown_type]}</td>
                  <td className="num">{dll ? usd(dll) : "None"}</td>
                  <td className="num">{(a.instant ? a.payout?.consistency_steps?.[0] ?? a.payout?.consistency_pct : r.consistency_pct) ? `${a.instant ? a.payout?.consistency_steps?.[0] ?? a.payout?.consistency_pct : r.consistency_pct}%` : "None"}</td>
                  <td className="num">{r.min_days ?? 0}</td>
                  <td className="num">{contracts(a)}</td>
                  <td className={bots === "banned" ? "text-loss" : ""}>{BOTS[bots]}</td>
                  <td className="num">{price || "Not read"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function WatchNote({ watch }: { watch: RuleWatch | undefined }) {
  if (!watch || watch.read === 0)
    return <p className="hint">The daily check has not read this firm&apos;s rule pages yet, so a rule change would not show here.</p>;
  if (watch.changed.length)
    return (
      <div className="rounded-[var(--r-ctl)] border border-caution/35 px-4 py-2.5 text-[15px] text-caution">
        <p>Numbers changed on {firmById(watch.firm)?.name}&apos;s rule pages after the rules here were checked. Read the page before relying on these results.</p>
        <ul className="mt-1 list-disc pl-5">
          {watch.changed.map((c) => (
            <li key={c.url}>
              <a className="underline" href={c.url} target="_blank" rel="noreferrer">Page changed {c.on}</a>
              {c.added.length > 0 && `: now shows ${c.added.slice(0, 6).join(", ")}`}
              {c.removed.length > 0 && `, no longer ${c.removed.slice(0, 6).join(", ")}`}
            </li>
          ))}
        </ul>
      </div>
    );
  return <p className="hint">{watch.read} of {watch.pages} rule pages read, last on {watch.lastRead}. No change in their numbers since the rules were checked.</p>;
}

let seq = 0;
const key = () => `a${++seq}`;

export function FirmAccounts({ sources, exams, watch, values }: {
  sources: { id: string; name: string; market: string }[]; exams: ExamSource[]; watch: RuleWatch[]; values: (RuleValue & { url: string })[];
}) {
  const accounts = useMemo(() => withChanges(ACCOUNTS, values), [values]);
  const byId = (x: string) => accounts.find((a) => a.id === x);
  const [id, setId] = useState(FIRST);
  const account = byId(id) as Account;
  const firm = firmById(account.firm)!;
  const [fees, setFees] = useState<Fees>(() => feesOf(account));
  const instant = account.instant ?? false;
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [at, setAt] = useState({ profit: "", room: "", used_days: "", traded_days: "", best_day: "" });
  const [oos, setOos] = useState("");
  const [today, setToday] = useState<TodayResult | null>(null);
  const [runs, setRuns] = useState<FundedRun[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const usable = sources.filter((s) => currencyFor(s.market) === "USD");
  // Passed exams are unseen days, the others are not known to be, so one simulation takes one kind.
  const examRows = rows.flatMap((r) => exams.find((e) => e.id === r.examId) ?? []);
  const otherRows = rows.length > examRows.length;
  const days = examRows.length > 1 ? sharedDays(examRows) : null;

  const clear = () => { setToday(null); setRuns(null); setErr(null); };
  const pick = (next: Account | undefined) => {
    if (!next) return;
    setId(next.id);
    setFees(feesOf(next));
    clear();
  };
  const mine = accounts.filter((a) => a.firm === account.firm);
  const plans = [...new Set(mine.map((a) => a.plan))];
  const sizes = mine.filter((a) => a.plan === account.plan);

  function input() {
    if (!rows.length) return setErr("Add at least one strategy or pasted trade list.");
    const lists = rows.map((r) => ({
      name: r.name.trim() || "Unnamed", contracts: Number(r.contracts), minis: Number(r.minis),
      ...(r.examId ? { examId: r.examId } : r.strategyId ? { strategyId: r.strategyId } : { trades_csv: r.csv }),
    }));
    if (lists.some((l) => !(l.contracts > 0))) return setErr("Contracts must be above zero on every list.");
    const money = (v: string) => (v.trim() === "" ? null : Number(v));
    const f = { eval_fee: money(fees.eval_fee), activation_fee: money(fees.activation_fee), monthly_fee: money(fees.monthly_fee) };
    if (Object.values(f).some((x) => x != null && !(x >= 0))) return setErr("Prices must be zero or more, or left empty.");
    let where = null;
    if (running && !instant) {
      if (at.profit.trim() === "" || at.room.trim() === "") return setErr("Enter the profit so far and the room left before the account fails.");
      where = {
        profit: Number(at.profit), room: Number(at.room), used_days: Number(at.used_days || 0),
        traded_days: Number(at.traded_days || 0), best_day: Number(at.best_day || 0),
      };
      if (!Object.values(where).every(Number.isFinite) || !(where.room > 0)) return setErr("Check the account figures. The room left must be above zero.");
    }
    return { accountId: account.id, lists, fees: f, start: where, oos_start: oos || null };
  }

  const go = (what: "today" | "pass") => {
    clear();
    const body = input();
    if (!body) return;
    start(async () => {
      if (what === "today") {
        const r = await runTodayPick(body);
        if (!r.ok) return setErr(r.error);
        setToday(r.data);
      } else {
        const r = await runAccountSim(body);
        if (!r.ok) return setErr(r.error);
        setRuns(r.data.runs);
      }
    });
  };

  const edit = (i: number, patch: Partial<Row>) => { clear(); setRows((rs) => rs.map((x, j) => (j === i ? { ...x, ...patch } : x))); };
  const add = (row: Omit<Row, "key" | "contracts" | "minis">, minis = 1) => { clear(); setRows((r) => [...r, { key: key(), contracts: "1", minis: String(minis), ...row }]); };
  const feeKnown = Object.values(fees).every((v) => v.trim() !== "");

  return (
    <div className="space-y-5">
      <fieldset className="min-w-0 space-y-5" disabled={pending}>
        <section className="panel">
          <h2 className="panel-title">Account</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="field">
              Firm
              <select className="input" value={account.firm} onChange={(e) => {
                const theirs = accounts.filter((a) => a.firm === e.target.value);
                pick(theirs.find((a) => a.size === account.size && !a.instant) ?? theirs[0]);
              }}>
                {FIRMS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
            <label className="field">
              Plan
              <select className="input" value={account.plan} onChange={(e) => pick(mine.find((a) => a.plan === e.target.value && a.size === account.size) ?? mine.find((a) => a.plan === e.target.value))}>
                {plans.map((p) => <option key={p} value={p}>{mine.find((a) => a.plan === p)?.instant ? `${p} (instant funding)` : p}</option>)}
              </select>
            </label>
            <label className="field">
              Size
              <select className="input" value={account.id} onChange={(e) => pick(byId(e.target.value))}>
                {sizes.map((a) => <option key={a.id} value={a.id}>{a.size}</option>)}
              </select>
            </label>
          </div>

          <dl className="mt-4 grid gap-x-8 gap-y-2 text-[15px] md:grid-cols-2">
            {facts(account).map(([k, v]) => (
              <div key={k} className="flex gap-3 border-t border-line pt-2">
                <dt className="w-40 shrink-0 text-dim">{k}</dt>
                <dd className="num min-w-0">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-[15px] leading-relaxed">{payoutLine(account)}</p>
          <p className={`mt-2 text-[15px] leading-relaxed ${firm.bots.status === "banned" ? "text-loss" : ""}`}><strong>Algos:</strong> {firm.bots.note}</p>
          <p className="mt-1 text-[15px] leading-relaxed"><strong>From India:</strong> {firm.india}</p>
          {account.notes.length > 0 && (
            <ul className="hint mt-2 list-disc pl-5">{account.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          )}
          <Compare accounts={accounts} account={account} onPick={pick} />
          <div className="mt-3 space-y-2">
            <AutoRules account={account} values={values} />
            <WatchNote watch={watch.find((w) => w.firm === firm.id)} />
          </div>
          <details className="mt-2 text-[14.5px]">
            <summary className="cursor-pointer text-dim">Rules read from the firm&apos;s pages on {CHECKED}</summary>
            <ul className="mt-1 list-disc break-all pl-5">
              {firm.sources.map((u) => <li key={u}><a className="underline" href={u} target="_blank" rel="noreferrer">{u.replace("https://", "")}</a></li>)}
            </ul>
            <p className="hint mt-2">News rules, flat by time rules and hedging rules are not simulated. Not added yet: {NOT_ADDED}</p>
          </details>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {([["eval_fee", "Evaluation price ($)"], ["activation_fee", "Activation fee ($)"], ["monthly_fee", "Monthly price ($)"]] as const).map(([k, label]) => (
              <label key={k} className="field">
                {label}
                <input className="input num" inputMode="decimal" placeholder="Not checked, enter it" value={fees[k]} onChange={(e) => { clear(); setFees((f) => ({ ...f, [k]: e.target.value })); }} />
              </label>
            ))}
          </div>
        </section>

        <section className="panel">
          <h2 className="panel-title">Strategies (up to 4)</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            <select
              className="input w-auto max-w-full" value="" aria-label="Add a passed exam" disabled={rows.length >= 4 || otherRows}
              onChange={(e) => {
                const x = exams.find((y) => y.id === e.target.value);
                if (x) add({ name: x.name, examId: x.id, csv: "" }, x.minis);
              }}
            >
              <option value="">{exams.length ? "Add a passed final exam" : "No passed final exam on US futures yet"}</option>
              {exams.filter((x) => !rows.some((r) => r.examId === x.id)).map((x) => <option key={x.id} value={x.id}>{`${x.name}, ${x.symbol}, ${niceDay(x.first)} to ${niceDay(x.last)}`}</option>)}
            </select>
            <select
              className="input w-auto" value="" aria-label="Add a saved strategy" disabled={rows.length >= 4 || examRows.length > 0}
              onChange={(e) => {
                const s = usable.find((x) => x.id === e.target.value);
                if (s) add({ name: s.name, strategyId: s.id, csv: "" });
              }}
            >
              <option value="">{usable.length ? "Add a saved strategy" : "No saved US dollar strategy has trades yet"}</option>
              {usable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button className="btn" type="button" disabled={rows.length >= 4 || examRows.length > 0} onClick={() => add({ name: `List ${rows.length + 1}`, csv: "" })}>
              Paste a trade list
            </button>
          </div>
          {rows.length === 0 && (
            <p className="text-dim">
              A passed final exam gives the honest chance: its days were never used to build the rule. You can also add a saved strategy, or paste date,pnl lines in US dollars for one contract, after costs.
            </p>
          )}
          <div className="space-y-3">
            {rows.map((r, i) => (
              <div key={r.key} className="grid items-start gap-2 md:grid-cols-[14rem_6rem_9rem_1fr_auto]">
                <input className="input" aria-label="Name" value={r.name} onChange={(e) => edit(i, { name: e.target.value })} />
                <input className="input num" aria-label="Contracts" inputMode="decimal" value={r.contracts} onChange={(e) => edit(i, { contracts: e.target.value })} />
                <select className="input" aria-label="Contract type" disabled={Boolean(r.examId)} value={r.minis} onChange={(e) => edit(i, { minis: e.target.value })}>
                  <option value="1">Mini</option>
                  <option value="0.1">Micro</option>
                </select>
                {r.examId
                  ? <ExamNote exam={exams.find((e) => e.id === r.examId)} firm={firm} />
                  : r.strategyId
                  ? <p className="py-2 text-[14.5px] text-dim">Uses the trades stored on this strategy.</p>
                  : <textarea className="input num h-20 text-[14px]" aria-label="Trades" placeholder="2025-01-02,250" value={r.csv} onChange={(e) => edit(i, { csv: e.target.value })} />}
                <button className="btn-ghost btn-sm md:mt-1" type="button" onClick={() => { clear(); setRows((rs) => rs.filter((_, j) => j !== i)); }}>Remove</button>
              </div>
            ))}
          </div>
          {days && <p className="hint mt-2">Only {niceDay(days.first)} to {niceDay(days.last)} is counted, the days every chosen exam covers.</p>}
          {examRows.length > 1 && !days && <p className="mt-2 text-[14.5px] text-caution">These exams share no days, so they cannot be simulated together.</p>}
        </section>

        <section className="panel">
          <h2 className="panel-title">{instant ? "Payouts" : "Where the account stands"}</h2>
          {instant ? (
            <p className="text-[15px]">This account has no evaluation, so there is no pass chance or today&apos;s pick. The figure to look at is what it pays.</p>
          ) : (
            <label className="flex items-center gap-2 text-[15px]">
              <input type="checkbox" checked={running} onChange={(e) => { clear(); setRunning(e.target.checked); }} />
              I am part way through this evaluation
            </label>
          )}
          {running && !instant && (
            <>
              <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
                {([["profit", "Profit or loss so far ($)"], ["room", "Room left before it fails ($)"], ["used_days", "Days used"], ["traded_days", "Days traded"], ["best_day", "Best day so far ($)"]] as const).map(([k, label]) => (
                  <label key={k} className="field">
                    {label}
                    <input className="input num" inputMode="decimal" value={at[k]} onChange={(e) => { clear(); setAt((a) => ({ ...a, [k]: e.target.value })); }} />
                  </label>
                ))}
              </div>
              <p className="hint mt-2">Your firm&apos;s dashboard shows the loss limit as a balance. Room left is your balance minus that limit.</p>
            </>
          )}
          <div className="mt-4 flex flex-wrap items-end gap-3">
            {instant ? (
              <button className="btn-primary" type="button" onClick={() => go("pass")}>Payout chance from a new account</button>
            ) : (
              <>
                <button className="btn-primary" type="button" onClick={() => go("today")}>Pick today&apos;s strategies</button>
                <button className="btn" type="button" onClick={() => go("pass")}>Pass chance from a fresh account</button>
              </>
            )}
            <label className="field">
              Only count days from (optional)
              <input className="input" type="date" value={oos} onChange={(e) => { clear(); setOos(e.target.value); }} />
            </label>
          </div>
          <p className="hint mt-2">The date applies to the {instant ? "payout" : "pass"} chance button. Use it to leave out the days a strategy was built on.</p>
        </section>
      </fieldset>

      {pending && <p className="text-dim" role="status">Simulating…</p>}
      {err && <ErrorNote>{err}</ErrorNote>}
      {(today || runs) && otherRows && (
        <p className="text-[15px] text-caution">
          These lists were saved or pasted, so the site cannot tell whether the rule was tuned on these days. Only a passed final exam is known to be unseen. Treat this chance as possibly too high.
        </p>
      )}
      {(today || runs) && examRows.length > 0 && (
        <p className="text-[15px] text-dim">Only passed exams can be chosen, so these days went well by selection. Read the chance as the high side.</p>
      )}
      {today && <Today r={today} />}
      {runs && (instant ? <Payouts runs={runs} feeKnown={feeKnown} /> : <Pass runs={runs} feeKnown={feeKnown} />)}
    </div>
  );
}

/** What an exam list is made of, and what the chosen firm would not have allowed in it. */
function ExamNote({ exam, firm }: { exam?: ExamSource; firm: { id: string; name: string; flatBy: string } }) {
  if (!exam) return <p className="py-2 text-[14.5px] text-dim">This exam is no longer listed. Remove it.</p>;
  const late = exam.late[firm.id] ?? 0;
  return (
    <div className="py-2 text-[14.5px] text-dim">
      <p>Unseen days, {niceDay(exam.first)} to {niceDay(exam.last)}, <span className="num">{exam.trades}</span> trades.</p>
      {late > 0 && (
        <p className="text-caution">
          <span className="num">{late}</span> of them were still open after {clockTime(firm.flatBy)} Chicago, when {firm.name} closes positions. The chance counts them as tested, not as the firm would have closed them.
        </p>
      )}
    </div>
  );
}

const PAST = "A pass or payout chance repeats what these trade lists did in the past. For a strategy that has not passed the Validate checks, treat it as unproven.";

function Today({ r }: { r: TodayResult }) {
  const best = r.rows[0]!;
  const held = best.newer;
  const shown = held ?? best.choose;
  const nothing = best.choose.pass_rate === 0;
  const luck = shown.pass_rate <= shown.no_edge_pass_rate + 0.02;
  return (
    <section className="panel space-y-3">
      <h2 className="panel-title">Today&apos;s pick</h2>
      {nothing ? (
        <p className="text-[18px] font-semibold text-loss">No mix of these lists passed in any simulated attempt.</p>
      ) : (
        <p className="text-[18px] font-semibold">
          Trade {best.lists.join(" + ")}: passed {pct01(shown.pass_rate)} of simulated attempts{held ? " on newer days it was not picked on" : ""}.
        </p>
      )}
      {!nothing && luck && <p className="text-[15px] text-caution">That is no better than the same ups and downs with no edge ({pct01(shown.no_edge_pass_rate)}). The pick is luck as far as this data can tell.</p>}
      {!held && <p className="text-[15px] text-caution">Fewer than 60 shared days, so nothing was held back to test the pick. Treat the figure as optimistic.</p>}
      <p className="text-[15px] leading-relaxed text-dim">
        This ranks your lists by how the account stands and how they behaved in the past. It does not read today&apos;s market.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Strategies</th>
              <th>Pass, days used to pick</th>
              {held && <th>Pass, newer days</th>}
              <th>No edge at all</th>
              <th>Lose the account on the next day</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.lists.join("+")}>
                <td>{x.lists.join(" + ")}</td>
                <td className="num">{pct01(x.choose.pass_rate)}</td>
                {held && <td className="num">{pct01(x.newer?.pass_rate)}</td>}
                <td className="num">{pct01((x.newer ?? x.choose).no_edge_pass_rate)}</td>
                <td className="num">{pct01(x.breach_next_day)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        {r.shared_days} shared days, {r.from} to {r.to}{r.cut ? `, picked on days up to ${r.cut}` : ""}. {r.n_sims.toLocaleString("en-US")} simulated attempts per figure. {PAST}
      </p>
      {r.notes.map((n) => <p key={n} className="text-[14.5px] text-caution">{n}</p>)}
    </section>
  );
}

function Pass({ runs, feeKnown }: { runs: FundedRun[]; feeKnown: boolean }) {
  const sizes = runs.find((x) => x.sizes)?.sizes;
  const sizedName = runs.find((x) => x.sizes)?.name;
  return (
    <section className="panel space-y-3">
      <h2 className="panel-title">Pass chance from a fresh account</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Strategies</th><th>Pass</th><th>Lose the account</th><th>Run out of days</th><th>Trading days to pass</th>
              <th>Cost per funded account</th><th>Any payout in 60 days</th><th>Average paid to you</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((x) => x.error ? (
              <tr key={x.name}><td>{x.name}</td><td colSpan={7} className="text-loss">{x.error}</td></tr>
            ) : (
              <tr key={x.name}>
                <td>{x.name}</td>
                <td className="num">{pct01(x.pass_rate)}</td>
                <td className="num">{pct01(x.fail_drawdown + x.fail_daily_limit)}</td>
                <td className="num">{pct01(x.timed_out)}</td>
                <td className="num">{num(x.median_days_to_pass, 0)}</td>
                <td className="num">{feeKnown ? usd(x.cost_per_funded) : "Enter prices"}</td>
                <td className="num">{x.funded ? pct01(x.funded.prob_any_payout) : "Not simulated"}</td>
                <td className="num">{x.funded ? usd(x.funded.mean_trader_total) : "Not simulated"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sizes && (
        <>
          <h3 className="text-[16px] font-semibold">{sizedName}: trade size</h3>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Size</th><th>Pass</th><th>Pass with no edge</th><th>Lose the account</th></tr></thead>
              <tbody>
                {sizes.map((s) => (
                  <tr key={s.size}>
                    <td className="num">{s.size}× your contracts</td>
                    <td className="num">{pct01(s.pass_rate)}</td>
                    <td className="num">{pct01(s.no_edge_pass_rate)}</td>
                    <td className="num">{pct01(s.fail_drawdown)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="hint">{PAST}</p>
      {[...new Set(runs.flatMap((x) => x.notes ?? []))].map((n) => <p key={n} className="text-[14.5px] text-caution">{n}</p>)}
    </section>
  );
}

function Payouts({ runs, feeKnown }: { runs: FundedRun[]; feeKnown: boolean }) {
  return (
    <section className="panel space-y-3">
      <h2 className="panel-title">Payouts from a new funded account, next 60 trading days</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Strategies</th><th>Any payout</th><th>Lose the account</th><th>Average paid to you</th><th>Middle case</th><th>Average paid minus price</th></tr>
          </thead>
          <tbody>
            {runs.map((x) => x.error || !x.funded ? (
              <tr key={x.name}><td>{x.name}</td><td colSpan={5} className="text-loss">{x.error ?? "Not simulated"}</td></tr>
            ) : (
              <tr key={x.name}>
                <td>{x.name}</td>
                <td className="num">{pct01(x.funded.prob_any_payout)}</td>
                <td className="num">{pct01(x.funded.breached)}</td>
                <td className="num">{usd(x.funded.mean_trader_total)}</td>
                <td className="num">{usd(x.funded.median_trader_total)}</td>
                <td className="num">{feeKnown ? usd(x.funded.net_per_funded) : "Enter prices"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">{PAST}</p>
      {[...new Set(runs.flatMap((x) => x.notes ?? []))].map((n) => <p key={n} className="text-[14.5px] text-caution">{n}</p>)}
    </section>
  );
}
