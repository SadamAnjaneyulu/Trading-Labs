"use client";

import { useState } from "react";
import type { AgentStep } from "@/lib/ai";
import type { BacktestResult } from "@/lib/engine";
import { BacktestRunTable } from "./BacktestRunTable";
import { CodeRunCard } from "./CodeRunCard";
import type { CodeRunResult } from "@/lib/agentTools";
import { Empty, ErrorNote } from "./ui";
import { Icon } from "./Icon";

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
  const [copied, setCopied] = useState<number | null>(null);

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
    return (
      <div className="panel max-w-3xl">
      <Empty title="The research agent needs a model key">
        Add GROQ_API_KEY to the web project&apos;s environment variables on Vercel, then redeploy. Every other tool works without it.
      </Empty>
      </div>
    );

  return (
    <div className="max-w-3xl">
      {msgs.length === 0 && (
        <div className="mb-6">
          <p className="mb-2.5 text-[13px] text-mute">Try one of these, or write your own below</p>
          <div className="flex flex-col gap-2">
            {STARTERS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => send(s)}
                disabled={busy}
                className="cursor-pointer rounded-[8px] border border-line bg-panel px-4 py-3 text-left text-[14px] leading-relaxed text-dim transition-colors hover:border-line-strong hover:text-text disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-3">
        {msgs.map((m, i) => (
          <div key={i} className={`rounded-[10px] border px-4 py-3.5 ${m.role === "user" ? "ml-auto max-w-[85%] border-line bg-raise" : "border-line bg-panel"}`}>
            <div className="mb-1.5 text-[12px] font-medium text-mute">
              {m.role === "user" ? "You" : `Research agent${m.provider ? `, answered by ${m.provider === "groq" ? "Groq" : "Cloudflare"}` : ""}`}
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
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(m.content);
                    setCopied(i);
                    setTimeout(() => setCopied((c) => (c === i ? null : c)), 2000);
                  } catch {
                    setErr("Your browser blocked copying. Select the text and copy it instead.");
                  }
                }}
                className="btn-ghost btn-sm -ml-2.5 mt-2"
              >
                <Icon name={copied === i ? "check" : "copy"} size={14} />
                {copied === i ? "Copied" : "Copy answer"}
              </button>
            )}
          </div>
        ))}
        {busy && (
          <p role="status" className="flex items-center gap-2 text-[13px] text-mute">
            <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
            Working on it. A backtest can take a minute.
          </p>
        )}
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
          aria-label="Message to the research agent"
          placeholder="Ask for a backtest, a data check or a research idea"
          className="input"
        />
        <div className="flex items-center gap-3">
          <button type="submit" disabled={busy || !text.trim()} className="btn-primary">
            {busy ? "Working" : "Send"}
          </button>
          {msgs.length > 0 && (
            <button type="button" onClick={() => { setMsgs([]); setErr(null); }} className="btn btn-sm">
              New chat
            </button>
          )}
          <span className="hint">Ctrl or Cmd and Enter sends. Chats are not saved, but every backtest run is recorded. One question can use up to 5 of the free daily requests.</span>
        </div>
      </form>
    </div>
  );
}
