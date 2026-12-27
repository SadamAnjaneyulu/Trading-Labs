"use client";

import { useId, useRef, useState } from "react";
import { unasked, type Card, type CardField, type CardRow } from "@/lib/card";

type Save = (edits: Record<string, string>) => Promise<Card | string>;

/** The settings behind one line of the card. */
function fieldsOf(row: CardRow, fields: CardField[]): CardField[] {
  const rule = (f: CardField) => f.key.startsWith("params.");
  const exit = (f: CardField) => /^params\.(stop|target|intraday)/.test(f.key), side = (f: CardField) => f.key === "params.direction";
  switch (row.label) {
    case "Instrument": return fields.filter((f) => f.key === "instrument");
    case "Bars": return fields.filter((f) => f.key === "timeframe");
    case "Side": return fields.filter(side);
    case "Exit": return fields.filter(exit);
    case "Entry": return fields.filter((f) => f.key === "template" || (rule(f) && !exit(f) && !side(f)));
    case "Rule": return fields.filter((f) => f.key === "template" || rule(f));
    default: return fields.filter((f) => f.label === row.label || f.label.startsWith(`${row.label},`));
  }
}

/** One setting. A choice is saved when it is picked, a typed value when the user leaves it or presses Enter. */
function Setting({ field, disabled, save }: { field: CardField; disabled: boolean; save: (key: string, value: string) => void }) {
  const id = useId();
  const [text, setText] = useState(field.value);
  const done = () => { if (text.trim() !== field.value) save(field.key, text); };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-[13px] text-mute">{field.label}</label>
      {field.kind === "choice" ? (
        <select id={id} className="input" value={field.value} disabled={disabled} onChange={(e) => save(field.key, e.target.value)}>
          {!field.options!.some(([v]) => v === field.value) && <option value="">Choose</option>}
          {field.options!.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
        </select>
      ) : (
        <input id={id} className="input" value={text} disabled={disabled} inputMode={field.kind === "number" ? "decimal" : undefined} autoComplete="off"
          onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      )}
    </div>
  );
}

/** What a test will do, before it runs. Every setting can be changed here, and nothing runs until the user presses Run. */
export function TestCard({ card, busy, onRun, onSave }: { card: Card; busy: boolean; onRun: () => void; onSave?: Save }) {
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Counts refused changes, so a box goes back to the saved value and never shows one that Run would not use.
  const [refusals, setRefusals] = useState(0);
  const pending = useRef(0);
  const work = useRef<Promise<Card>>(Promise.resolve(card));
  const fields = onSave ? card.fields ?? [] : [], problems = card.problems ?? [];

  const change = (edits: Record<string, string>) => {
    if (!onSave) return;
    pending.current++;
    setSaving(true);
    // One after the other, so a quick second change is not lost under the first.
    work.current = work.current.then(async (before) => {
      const r = await onSave(edits);
      setErr(typeof r === "string" ? r : null);
      if (typeof r === "string") setRefusals((n) => n + 1);
      return typeof r === "string" ? { ...before, problems: [{ field: "", text: r }] } : r;
    });
    const mine = work.current;
    void mine.finally(() => { pending.current--; if (work.current === mine) { setSaving(false); work.current = Promise.resolve(card); } });
  };
  // A value typed just before Run is saved first, and Run then uses it.
  const run = async () => {
    if (!pending.current) return onRun();
    if (!(await work.current).problems?.length) onRun();
  };
  const setting = (f: CardField) => <Setting key={`${f.key}=${f.value}#${refusals}`} field={f} disabled={busy} save={(key, value) => change({ [key]: value })} />;

  return (
    <div className="mt-2.5 overflow-hidden rounded-[10px] border border-line-strong bg-desk/50" style={{ boxShadow: "var(--shadow-control)" }}>
      <div className="flex items-center justify-between gap-2 border-b border-line bg-panel px-3.5 py-2">
        <span className="text-[13px] font-semibold tracking-[0.015em] text-dim">Pre-flight test plan</span>
        <span className="chip !py-px !text-[12px]">{problems.length ? `${problems.length} to finish` : "Ready to run"}</span>
      </div>
      <div className="p-3.5">
        {card.changes && card.changes.length > 0 && (
          <p className="mb-3 rounded-[7px] border border-accent/25 bg-accent-soft/60 px-3 py-2 text-[13.5px] text-text">
            <span className="font-semibold text-accent">Changed. </span>{card.changes.join(". ")}
          </p>
        )}
        {problems.length > 0 && (
          <div className="mb-3 rounded-[8px] border border-loss/40 border-l-[3px] border-l-loss bg-loss-soft px-3 py-2.5 text-[14px]">
            <p className="font-semibold text-loss">Finish this before you run:</p>
            <ul className="mt-1.5 flex flex-col gap-3">
              {problems.map((p) => {
                const field = fields.find((f) => f.key === p.field);
                return (
                  <li key={`${p.field}${p.text}`} className="flex flex-col gap-2">
                    <span className="text-text">{p.text}</span>
                    {onSave && p.fix && <button type="button" disabled={busy} onClick={() => change(p.fix!.edits)} className="btn btn-sm self-start">{p.fix.label}</button>}
                    {field && setting(field)}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <dl className="divide-y divide-line-soft rounded-[8px] border border-line bg-panel text-[14px]">
          {card.rows.map((r) => {
            const mine = fieldsOf(r, fields).filter((f) => !problems.some((p) => p.field === f.key));
            const flagged = unasked(r.from);
            return (
              <div key={r.label} className="px-3 py-2">
                <dt className="flex items-center gap-1.5 text-[12.5px] text-mute">
                  <span className="font-medium text-dim">{r.label}</span>
                  <span className={flagged ? "rounded-full bg-loss-soft px-1.5 py-px font-medium text-loss" : ""}>({r.from})</span>
                </dt>
                <dd className="mt-0.5 flex items-start justify-between gap-3">
                  <span className="min-w-0 break-words font-medium text-text">{r.value}</span>
                  {mine.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOpen(open === r.label ? null : r.label)}
                      aria-expanded={open === r.label}
                      aria-label={`Change ${r.label.toLowerCase()}`}
                      className={`btn-ghost btn-sm -my-1 shrink-0 !h-7 !px-2.5 !text-[13px] ${open === r.label ? "!bg-accent-soft !text-accent" : ""}`}
                    >
                      {open === r.label ? "Close" : "Change"}
                    </button>
                  )}
                </dd>
                {open === r.label && mine.length > 0 && (
                  <dd className="mt-2.5 grid gap-3 rounded-[7px] border border-line bg-desk/60 p-2.5 sm:grid-cols-2">
                    {mine.map(setting)}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
        {card.code && (
          <details className="mt-3 rounded-[8px] border border-line bg-panel px-3 py-2">
            <summary className="cursor-pointer text-[13.5px] font-medium text-dim hover:text-text">Show the AI&apos;s code</summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-[6px] border border-line bg-desk p-2.5 font-mono text-[12.5px] leading-relaxed">{card.code}</pre>
          </details>
        )}
        {card.notTested.length > 0 && (
          <div className="mt-3 rounded-[8px] border border-loss/35 bg-loss-soft px-3 py-2.5 text-[13.5px] text-loss">
            <p className="font-semibold">Check before you run:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{card.notTested.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
        {err && <p role="alert" className="mt-3 text-[13.5px] font-medium text-loss">{err}</p>}
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-line-soft pt-3">
          <button type="button" onClick={() => void run()} disabled={busy || problems.length > 0} className="btn-primary btn-sm">
            {saving ? "Saving your change" : card.notTested.length ? "Run without these" : "Run this test"}
          </button>
        </div>
      </div>
    </div>
  );
}
