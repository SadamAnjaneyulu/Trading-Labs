"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { AgentStep, Provider } from "@/lib/ai";
import { withSteps } from "@/lib/agentHistory";
import { PROVIDER_NAMES } from "@/lib/agentProviders";
import { ToolResultView } from "./ResearchResults";
import { evidence, notChecked } from "@/lib/evidence";
import { lotWarning } from "@/lib/baseCosts";
import { ErrorNote } from "./ui";
import { Icon } from "./Icon";

/**
 * One research conversation shared by the docked side panel and the full agent page, so a chat
 * started on any page carries on as you move around the app. It lives in memory only: nothing is
 * stored on the device, and every run the agent makes is saved in the research ledger.
 */

export type Msg = { role: "user" | "assistant"; content: string; provider?: Provider; steps?: AgentStep[] };

type Chat = {
  msgs: Msg[];
  busy: boolean;
  err: string | null;
  send: (q: string) => Promise<void>;
  reset: () => void;
  setErr: (e: string | null) => void;
  dockOpen: boolean;
  setDockOpen: (open: boolean) => void;
  strategyIdea: string | null;
  setStrategyIdea: (idea: string | null) => void;
};

const Ctx = createContext<Chat | null>(null);

/** Same number as AI_SETTINGS.maxSteps, which lives with the server code. */
const AGENT_MAX_STEPS = 10;

/** Sent when the agent has changed a saved strategy, so an open editor does not save its old copy over it. */
export const STRATEGY_CHANGED = "tl:strategy-changed";

function announceChanges(steps?: AgentStep[]) {
  for (const s of steps ?? []) {
    const id = (s.args as { id?: unknown } | null)?.id;
    if (s.ok && s.tool === "save_strategy" && typeof id === "string") window.dispatchEvent(new CustomEvent(STRATEGY_CHANGED, { detail: id }));
  }
}

export const NEW_STRATEGY_PATH = "/app/strategies/new";

const PAGE_NAMES: Record<string, string> = {
  "/app": "desk status", "/app/pipeline": "pipeline", "/app/strategies": "strategy registry", "/app/lab": "metrics lab",
  "/app/validate": "validation tools", "/app/gates": "gates", "/app/funded": "funded lab", "/app/data": "market data",
  "/app/live": "live and paper", "/app/settings": "settings", "/app/assistant": "research agent",
  [NEW_STRATEGY_PATH]: "new strategy", "/app/charts": "research charts",
};

export function AgentChatProvider({ children }: { children: React.ReactNode }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dockOpen, setDockOpen] = useState(false);
  const [strategyIdea, setStrategyIdea] = useState<string | null>(null);
  const path = usePathname();
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  const busyRef = useRef(false);

  const send = useCallback(
    async (q: string) => {
      const question = q.trim();
      if (!question || busyRef.current) return;
      busyRef.current = true;
      const next: Msg[] = [...msgsRef.current, { role: "user", content: question }];
      setMsgs(next);
      setErr(null);
      setBusy(true);
      try {
        const page = PAGE_NAMES[path] ?? (path.startsWith("/app/strategies/") ? "strategy detail" : undefined);
        const res = await fetch("/api/assistant", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messages: next.map(({ role, content, steps }) => ({ role, content: withSteps(content, steps) })), page }),
        });
        const j = await res.json().catch(() => null);
        announceChanges(j?.steps);
        if (j?.ok) {
          setMsgs([...next, { role: "assistant", content: j.text, provider: (j.providers as Provider[] | undefined)?.at(-1), steps: j.steps }]);
        } else {
          const completed = (j?.steps as AgentStep[] | undefined)?.filter(step => step.ok);
          if (completed?.length) setMsgs([...next, {
            role: "assistant", content: "Completed research steps are shown above. The model was unavailable to summarize them.", steps: completed,
          }]);
          setErr(j?.error ?? `The assistant did not answer (error ${res.status}).`);
        }
      } catch {
        setErr("Could not reach the app. Check your connection and try again.");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [path],
  );

  const reset = useCallback(() => {
    if (busyRef.current) return;
    setStrategyIdea(null);
    setMsgs([]);
    setErr(null);
  }, []);

  return <Ctx.Provider value={{ msgs, busy, err, send, reset, setErr, dockOpen, setDockOpen, strategyIdea, setStrategyIdea }}>{children}</Ctx.Provider>;
}

export function useAgentChat(): Chat {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAgentChat needs AgentChatProvider");
  return c;
}

/** Says what stands behind an answer, from the steps that ran and not from the model's words. */
function Basis({ steps }: { steps?: AgentStep[] }) {
  const e = evidence(steps);
  if (e.kind === "tested")
    return <p className="mb-2 text-[12px] text-mute">Tested on your data. The text is written by the model; the tables and charts below come from the test itself, so trust them over the text.</p>;
  return (
    <p className="mb-2 rounded-[8px] border border-loss px-3 py-2 text-[13px] text-loss">
      {e.kind === "queued" ? "The test is queued and has not finished. There are no results yet." : "No test was run for this answer. Do not treat any result in it as tested."}
    </p>
  );
}

function LotWarning({ args }: { args: unknown }) {
  const a = args as { symbol?: unknown; execution?: unknown } | null;
  const text = lotWarning(a?.symbol, a?.execution);
  return text ? <p className="mt-2 text-[13px] text-loss">{text}</p> : null;
}

const STEP_NAMES: Record<string, string> = {
  list_market_data: "Read the market data list",
  list_instruments: "Read your instruments",
  test_idea: "Tested your idea",
  run_checks: "Ran the tests in order",
  run_backtest: "Ran a backtest grid",
  validate_strategy: "Validated in and out of sample",
  time_of_day_profile: "Ran a time profile study",
  check_strategy_code: "Checked the AI written code",
  get_example_code: "Read example strategy code",
  get_run_trades: "Listed one combination's trades and deeper stats",
  series_stats: "Ran random walk and mean reversion tests",
  order_book_study: "Ran an order book study",
  run_python_strategy: "Ran AI written code in a sandbox",
  score_trades: "Scored a trade list",
  list_templates: "Read the backtest templates",
  list_strategies: "Read your strategy list",
  get_strategy: "Read a saved strategy",
  save_strategy: "Saved a strategy",
  save_strategy_code: "Saved strategy code",
  read_strategy_code: "Read saved strategy code",
  edit_strategy_code: "Edited saved strategy code",
  list_research_runs: "Read your research ledger",
  get_research_run: "Read an earlier result",
  rerun_research_run: "Reran an earlier result",
  train_ml_model: "Trained and tested an ML model",
  start_bulk_backtest: "Started a bulk backtest",
  get_bulk_backtest: "Read a bulk backtest",
  estimate_run: "Estimated a run",
  submit_job: "Queued a run",
  get_job: "Read a queued run",
  cancel_job: "Cancelled a queued run",
  set_oos_lock: "Locked an out of sample window",
  list_paper_books: "Read your paper books",
  create_paper_book: "Created a paper book",
  paper_order: "Changed a paper order",
  get_gates: "Read your gates",
  set_gates: "Changed your gates",
  list_rule_sets: "Read your prop rule sets",
  run_funded_lab: "Ran a prop sim",
};

export const STARTERS = [
  "What market data is in the lake right now?",
  "Is there an intraday bias on BTCUSDT? Take the 5 minute return for every 5 minute slot over the past year.",
  "Test a 15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk.",
];

/** The conversation and the message box. compact fits the side panel. */
export function ChatThread({ compact = false, ideaExample }: { compact?: boolean; ideaExample?: string }) {
  const { msgs, busy, err, send, reset, setErr, setStrategyIdea, setDockOpen } = useAgentChat();
  const [text, setText] = useState("");
  const [copied, setCopied] = useState<number | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!busy && msgs.at(-1)?.role === "assistant") latest.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    else if (msgs.length) end.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [msgs.length, busy]);

  const submit = (q: string) => {
    if (busy || !q.trim()) return;
    setText("");
    void send(q);
  };

  const chooseIdea = (idea: string) => {
    setStrategyIdea(idea);
    setDockOpen(false);
  };

  return (
    <div className={compact ? "flex min-h-0 flex-1 flex-col" : ""}>
      <div className={compact ? "min-h-0 flex-1 overflow-y-auto px-4 py-3" : ""}>
        {msgs.length === 0 && !ideaExample && (
          <div className="mb-6">
            <p className="mb-2.5 text-[13px] text-mute">Describe an idea in plain words, or try one of these</p>
            <div className="flex flex-col gap-2">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => submit(s)}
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
            <div key={i} ref={i === msgs.length - 1 ? latest : undefined} className={`min-w-0 rounded-[10px] border px-4 py-3.5 ${m.role === "user" ? "ml-auto max-w-[85%] border-line bg-raise" : "border-line bg-panel"}`}>
              <div className="mb-1.5 text-[12px] font-medium text-mute">
                {m.role === "user" ? "You" : `Agent${m.provider ? `, answered by ${PROVIDER_NAMES[m.provider]}` : ""}`}
              </div>
              {m.role === "assistant" && <Basis steps={m.steps} />}
              <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{m.content}</div>
              {m.steps?.map((st, k) => (
                <div key={k} className="mt-3 min-w-0">
                  <p className={`text-[12px] ${st.ok ? "text-mute" : "text-loss"}`}>
                    {STEP_NAMES[st.tool] ?? st.tool}
                    {st.ok ? "" : `: ${st.error}`}
                  </p>
                  {st.ok && <LotWarning args={st.args} />}
                  {st.ok ? <ToolResultView tool={st.tool} result={st.result} runId={st.runId} /> : null}
                  {st.ok && notChecked(st.tool, st.result) && <p className="hint mt-1">{notChecked(st.tool, st.result)}</p>}
                  {st.ok && st.runId && (
                    <Link href={`/app/runs/${st.runId}`} onNavigate={() => setDockOpen(false)} className="btn-ghost btn-sm -ml-2.5 mt-1">
                      Open stored run {st.runId}
                    </Link>
                  )}
                </div>
              ))}
              {m.role === "user" && (ideaExample ? (
                <button type="button" onClick={() => chooseIdea(m.content)} className="btn-ghost btn-sm -ml-2.5 mt-2">
                  Save as strategy
                </button>
              ) : (
                <Link href={NEW_STRATEGY_PATH} onNavigate={() => chooseIdea(m.content)} className="btn-ghost btn-sm -ml-2.5 mt-2">
                  Save as strategy
                </Link>
              ))}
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
              Working on it. A test can take a few minutes: the free model allows a limited amount of text each minute, so the agent sometimes waits.
            </p>
          )}
          {err && <ErrorNote>{err}</ErrorNote>}
          <div ref={end} />
        </div>
      </div>
      <form
        className={`flex flex-col gap-2 ${compact ? "border-t border-line px-4 py-3" : "mt-4"}`}
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(text);
          }}
          rows={compact ? 3 : ideaExample ? 6 : 4}
          aria-label="Message to the research agent"
          placeholder={ideaExample ? "Say the instrument, the bar size and the rule. The agent works out the dates, the split and the costs." : "Say the instrument, the bar size and the rule to test"}
          className="input"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy || !text.trim()} className="btn-primary">
            {busy ? "Working" : ideaExample ? "Ask the agent" : "Send"}
          </button>
          {ideaExample && !text && (
            <button type="button" onClick={() => setText(ideaExample)} className="btn">
              Load example
            </button>
          )}
          {msgs.length > 0 && (
            <button type="button" onClick={reset} disabled={busy} className="btn btn-sm">
              New chat
            </button>
          )}
          {!compact && (
            <span className="hint">Ctrl or Cmd and Enter sends. Chats are not saved, but every run is recorded in the research ledger. One question can use up to {AGENT_MAX_STEPS} of the free daily requests.</span>
          )}
        </div>
      </form>
    </div>
  );
}
