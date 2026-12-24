"use client";

import { useState, useTransition } from "react";
import { setRunNote } from "@/app/examActions";
import { ErrorNote } from "./ui";

/** The user's own label on a run, such as "wrong rule". The run stays a try and its days stay seen. */
export function RunNote({ runId, note }: { runId: string; note: string | null }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (text === null)
    return (
      <p className="mb-4 text-[14.5px] text-dim">
        {note && <span className="text-caution">{note}. </span>}
        <button type="button" className="underline" onClick={() => setText(note ?? "")}>{note ? "Change this label" : "Add a label"}</button>
      </p>
    );
  return (
    <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const r = await setRunNote(runId, text).catch(() => ({ ok: false as const, error: "The app did not answer. Try again." }));
        setError(r.ok ? null : r.error);
        if (r.ok) setText(null);
      });
    }}>
      <label className="field max-w-full">
        Label
        <input className="input w-96 max-w-full" maxLength={120} autoFocus value={text} placeholder="Wrong rule" onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="submit" className="btn" disabled={pending}>{pending ? "Saving" : "Save"}</button>
      <button type="button" className="btn-ghost" disabled={pending} onClick={() => setText(null)}>Cancel</button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </form>
  );
}
