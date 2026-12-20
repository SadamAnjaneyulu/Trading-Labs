"use client";

import { useState } from "react";
import type { AgentStep } from "@/lib/ai";
import type { BacktestResult } from "@/lib/engine";
import { BacktestRunTable } from "./BacktestRunTable";
import { CodeRunCard } from "./CodeRunCard";
import type { CodeRunResult } from "@/lib/agentTools";
import { ErrorNote } from "./ui";

type Msg = { role: "user" | "assistant"; content: string; provider?: string; steps?: AgentStep[] };

const STEP_NAMES: Record<string, string> = { list_market_data: "Read the market data list", list_instruments: "Read your instruments", run_backtest: "Ran a backtest", run_python_strategy: "Ran AI written code in a sandbox" };

const STARTERS = [
  "What market data is in the lake right now?",
  "Backtest a 15 minute opening range breakout on NIFTYFUT 5 minute bars, stop at the opposite side of the range, targets 1, 1.5 and 2 times risk.",
  "Test a gap fade on MNQ: gaps of 0.2%, 0.3% and 0.5%, stop 20 points, exit at session end.",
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
      if (j?.ok) setMsgs([...next, { role: "assistant", content: j.text, provider: (j.providers as string[] | undefined)?.at(-1), steps: j.steps }]);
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
            {m.steps?.map((st, k) => (
              <div key={k} className="mb-2">
                <p className={`text-[12px] ${st.ok ? "text-mute" : "text-loss"}`}>
                  {STEP_NAMES[st.tool] ?? st.tool}
                  {st.ok ? "" : `: ${st.error}`}
                </p>
                {st.ok && st.tool === "run_backtest" && st.result ? <BacktestRunTable r={st.result as BacktestResult} /> : null}
                {st.ok && st.tool === "run_python_strategy" && st.result ? <CodeRunCard r={st.result as CodeRunResult} /> : null}
              </div>
            ))}
            <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{m.content}</div>
            {m.role === "assistant" && (
              <button onClick={() => navigator.clipboard?.writeText(m.content)} className="mt-2 text-[12px] text-mute hover:text-text">
                Copy
              </button>
            )}
          </div>
        ))}
        {busy && <p className="text-[13px] text-mute">Working on it. A backtest can take a minute.</p>}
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
          placeholder="Ask for a backtest, a data check or a research idea"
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
          <span className="hint">Chats are not saved, but every backtest run is recorded. One question can use up to 5 of the free daily requests.</span>
        </div>
      </form>
    </div>
  );
}
