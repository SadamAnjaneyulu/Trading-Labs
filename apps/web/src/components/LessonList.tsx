"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Row = { id: number; asked: string; text: string; active: boolean; always: boolean };

/** Every saved lesson, to edit, switch off or delete. */
export function LessonList({ lessons }: { lessons: Row[] }) {
  const router = useRouter();
  const [note, setNote] = useState("");

  async function send(method: "PATCH" | "DELETE", body: object) {
    const res = await fetch("/api/lessons", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    setNote(res?.ok ? "Saved." : (((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Not saved."));
    router.refresh();
  }

  return (
    <section className="panel lg:col-span-2">
      <h2 className="panel-title">Agent lessons</h2>
      <p className="mb-4 leading-relaxed text-dim">
        Your corrections of how a request was read. The agent gets at most three, only for similar requests. Add one with &quot;That was wrong&quot; under an answer.
      </p>
      {lessons.length === 0 && <p>No lessons yet.</p>}
      <ul className="space-y-3">
        {lessons.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <input type="checkbox" checked={l.active} aria-label="Use this lesson" onChange={(e) => void send("PATCH", { id: l.id, active: e.target.checked })} />
            <input className="input min-w-0 flex-1" defaultValue={l.text} maxLength={200} aria-label="Lesson"
              onBlur={(e) => { if (e.target.value.trim() !== l.text) void send("PATCH", { id: l.id, text: e.target.value }); }} />
            <button type="button" className="btn btn-sm" onClick={() => void send("DELETE", { id: l.id })}>Delete</button>
            <p className="hint w-full truncate">{l.always ? "Standing rule, sent with every request" : `From: ${l.asked}`}</p>
          </li>
        ))}
      </ul>
      {note && <p className="mt-3 text-dim" role="status">{note}</p>}
    </section>
  );
}
