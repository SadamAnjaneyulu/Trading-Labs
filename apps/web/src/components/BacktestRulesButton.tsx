"use client";

import { useState } from "react";
import { useAgentChat } from "./AgentChat";
import { Icon } from "./Icon";

export type RulesInput = { name: string; market: string; instrument?: string; timeframe?: string; hypothesis?: string; rules?: string; notes?: string };

const has = (v?: string) => !!v?.trim();
/** Rules, a hypothesis or notes: any of them is something to test. An idea saved from the chat has only notes. */
export const canBacktest = (s: RulesInput) => has(s.rules) || has(s.hypothesis) || has(s.notes);

/** The request the agent gets. Only the user's own words go in; the agent asks for anything they leave out. */
export function rulesPrompt(s: RulesInput): string {
  const rules = has(s.rules);
  return [
    rules ? `Backtest my saved strategy "${s.name}" from its rules.` : `Test my saved idea "${s.name}". It has no exact rules yet.`,
    has(s.instrument) ? `Instrument: ${s.instrument} (${s.market}).` : `Market: ${s.market}.`,
    has(s.timeframe) ? `Timeframe: ${s.timeframe}.` : "",
    has(s.hypothesis) ? `Hypothesis: ${s.hypothesis}` : "",
    rules ? `Rules:\n${s.rules}` : "",
    has(s.notes) ? `${rules ? "Notes" : "Idea"}:\n${s.notes}` : "",
    rules
      ? "Use a template only if it expresses these rules exactly. Otherwise write the strategy code with its numbers in PARAMS, check it, then run it. Use my saved execution settings, and ask me only for what is still missing, such as the in sample end date."
      : "If it asks whether a pattern or bias exists, run that study now. If it describes a strategy, tell me in one message which exact rules and settings you still need, with options, then backtest it.",
  ].filter(Boolean).join("\n");
}

/** Sends the strategy to the research agent in a chat of its own. `before` saves unsaved edits first, and stops the request when it returns false. */
export function BacktestRulesButton({ s, before, disabled = false }: { s: RulesInput; before?: () => Promise<boolean>; disabled?: boolean }) {
  const { isBusy, send, setDockOpen } = useAgentChat();
  const [chat, setChat] = useState<string | null>(null);
  const busy = isBusy(chat);
  const ready = canBacktest(s);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn-primary"
        disabled={busy || disabled || !ready}
        aria-describedby={ready ? undefined : "backtest-needs"}
        onClick={async () => {
          if (before && !(await before())) return;
          setDockOpen(true);
          setChat(send(rulesPrompt(s), { fresh: true }));
        }}
      >
        <Icon name="assistant" size={14} />
        {busy ? "Agent working" : has(s.rules) || !ready ? "Backtest these rules" : "Backtest this idea"}
      </button>
      {!ready && <span id="backtest-needs" className="text-[14.5px] text-mute">Write rules, a hypothesis or notes first</span>}
    </span>
  );
}
