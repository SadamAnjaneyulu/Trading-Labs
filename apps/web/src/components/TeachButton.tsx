"use client";

import { useState } from "react";

/** The user's one line correction of how a request was read. */
export function TeachButton({ asked }: { asked: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");

  async function save() {
    const res = await fetch("/api/lessons", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ asked, text }) }).catch(() => null);
    const body = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : { error: "The site did not answer." };
    if (!res?.ok) return setNote(body.error ?? "Not saved.");
    setOpen(false);
    setText("");
    setNote("Saved. You can edit it in Settings.");
  }

  return (
    <span className="mr-2 inline-block align-top">
      {!open && <button type="button" className="btn-ghost btn-sm -ml-2.5 mt-2" onClick={() => { setOpen(true); setNote(""); }}>That was wrong</button>}
      {open && (
        <span className="mt-2 flex flex-wrap gap-2">
          <input autoFocus className="input" value={text} maxLength={200} aria-label="What did the agent read wrongly?" placeholder="What did it read wrongly?"
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") setOpen(false); }} />
          <button type="button" className="btn btn-sm" onClick={() => void save()}>Save lesson</button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
        </span>
      )}
      {note && <span className="hint block" role="status">{note}</span>}
    </span>
  );
}
