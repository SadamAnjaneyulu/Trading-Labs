"use client";

import { useState } from "react";
import { ErrorNote } from "./ui";

type Msg = { role: "user" | "assistant"; content: string; provider?: string };

const STARTERS = [
  "What 1 minute data do I need to test an opening range breakout on MNQ, and where can I get it free?",
  "Write a pandas function that resamples 1 minute OHLCV bars to 5 minutes by session.",
  "How should I handle bars where both stop and target are hit inside one bar?",
];

export function AssistantClient({ ready }: { ready: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    const next: Msg[] = [...msgs, { role: "user", content: question }];
    setMsgs(next);
    setText("");
    setErr(null);
    setBusy(true);
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: next.map(({ role, content }) => ({ role, content })) }),
      });
      const j = await res.json().catch(() => null);
      if (j?.ok) setMsgs([...next, { role: "assistant", content: j.text, provider: j.provider }]);
      else setErr(j?.error ?? `The assistant did not answer (error ${res.status}).`);
    } catch {
      setErr("Could not reach the app. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!ready)
    return <ErrorNote>The assistant has no model key yet. Add GROQ_API_KEY in the web project's settings on Vercel, then redeploy.</ErrorNote>;

  return (
    <div className="max-w-3xl">
      {msgs.length === 0 && (
        <div className="mb-5 flex flex-col gap-2">
          {STARTERS.map((s) => (
            <button key={s} onClick={() => send(s)} className="rounded-lg border border-line bg-panel px-3 py-2 text-left text-[14px] text-dim hover:text-text">
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-3">
        {msgs.map((m, i) => (
          <div key={i} className={`rounded-xl border px-4 py-3 ${m.role === "user" ? "border-flame/40 bg-panel" : "border-line"}`}>
            <div className="mb-1 text-[12px] font-semibold text-mute">
              {m.role === "user" ? "You" : `Assistant${m.provider ? ` (${m.provider === "groq" ? "Groq" : "Cloudflare"})` : ""}`}
            </div>
            <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{m.content}</div>
            {m.role === "assistant" && (
              <button onClick={() => navigator.clipboard?.writeText(m.content)} className="mt-2 text-[12px] text-mute hover:text-text">
                Copy
              </button>
            )}
          </div>
        ))}
        {busy && <p className="text-[13px] text-mute">Thinking...</p>}
        {err && <ErrorNote>{err}</ErrorNote>}
      </div>
      <form
        className="mt-4 flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(text);
          }}
          rows={4}
          placeholder="Ask about market data, code or a research idea"
          className="input"
        />
        <div className="flex items-center gap-3">
          <button type="submit" disabled={busy || !text.trim()} className="btn-primary">
            Ask
          </button>
          {msgs.length > 0 && (
            <button type="button" onClick={() => { setMsgs([]); setErr(null); }} className="btn btn-sm">
              New chat
            </button>
          )}
          <span className="hint">Chats are not saved. Each question uses one of the free daily requests.</span>
        </div>
      </form>
    </div>
  );
}
