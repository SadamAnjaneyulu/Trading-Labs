"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { deleteStrategy } from "@/app/actions";
import { setRunDeleted } from "@/app/runActions";

/** Edit and Delete for one run or strategy. Delete asks once more in place, and says what it does. */
export function RowActions({ kind, id, name, deleted = false, editable = true }: { kind: "run" | "strategy"; id: string; name: string; deleted?: boolean; editable?: boolean }) {
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The row leaves its table at once (globals.css hides it) and comes back if the server says no. */
  const [gone, setGone] = useState(false);
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    // Outside the transition, or it would not show until the server had answered.
    setGone(true);
    start(async () => {
      setError(null);
      try {
        const r = await fn();
        if (r.ok) return;
        setError(r.error ?? "That did not work. Try again.");
      } catch {
        setError("The app did not answer. Try again.");
      }
      setGone(false);
      setSure(false);
    });
  };
  if (deleted)
    return (
      <span className="inline-flex items-center gap-2" data-gone={gone || undefined}>
        <button type="button" className="btn btn-sm" disabled={pending} aria-label={`Put back ${name}`} onClick={() => act(() => setRunDeleted(id, false))}>{pending ? "Putting back" : "Put back"}</button>
        {error && <span role="alert" className="text-[14px] text-loss">{error}</span>}
      </span>
    );
  if (sure)
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-2 rounded-[8px] border border-loss/30 bg-loss-soft/70 px-2.5 py-1.5" data-gone={gone || undefined}>
        <span className="text-[13.5px] font-medium text-loss" role="status">
          {kind === "run" ? "Delete? It still counts as a try." : "Delete with its trades and paper record? This cannot be undone."}
        </span>
        <button type="button" className="btn-danger btn-sm !bg-loss !text-white hover:opacity-90" autoFocus disabled={pending} aria-label={`Yes, delete ${name}`}
          onClick={() => act(() => (kind === "run" ? setRunDeleted(id, true) : deleteStrategy(id)))}>{pending ? "Deleting" : "Yes, delete"}</button>
        <button type="button" className="btn-ghost btn-sm" disabled={pending} onClick={() => setSure(false)}>Keep</button>
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      {editable && <Link href={kind === "run" ? `/app/runs/${id}/edit` : `/app/strategies/${id}`} className="btn btn-sm" aria-label={`Edit ${name}`}>Edit</Link>}
      <button type="button" className="btn-ghost btn-sm text-mute hover:!bg-loss-soft hover:!text-loss" aria-label={`Delete ${name}`} onClick={() => setSure(true)}>Delete</button>
      {error && <span role="alert" className="text-[13.5px] text-loss">{error}</span>}
    </span>
  );
}
