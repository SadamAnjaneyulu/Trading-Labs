"use client";

import { useAgentChat } from "./AgentChat";
import { Icon } from "./Icon";

export type RulesInput = { name: string; market: string; instrument: string; timeframe: string; hypothesis: string; rules: string };

/** The request the agent gets. Only the user's own saved words go in; the agent asks for anything they leave out. */
export function rulesPrompt(s: RulesInput): string {
  return [
    `Backtest my saved strategy "${s.name}" from its rules.`,
    s.instrument ? `Instrument: ${s.instrument} (${s.market}).` : `Market: ${s.market}.`,
    s.timeframe ? `Timeframe: ${s.timeframe}.` : "",
    s.hypothesis ? `Hypothesis: ${s.hypothesis}` : "",
    `Rules:\n${s.rules}`,
    "Use a template only if it expresses these rules exactly. Otherwise write the strategy code with its numbers in PARAMS, check it, then run it. Use my saved execution settings, and ask me only for what is still missing, such as the in sample end date.",
  ].filter(Boolean).join("\n");
}

/** Sends the strategy's own rules to the research agent, which turns them into a tested strategy. */
export function BacktestRulesButton({ s }: { s: RulesInput }) {
  const { busy, send, setDockOpen } = useAgentChat();
  const empty = !s.rules.trim();
  return (
    <button
      type="button"
      className="btn-primary btn-sm"
      disabled={busy || empty}
      title={empty ? "Write the exact rules first, then save" : undefined}
      onClick={() => {
        setDockOpen(true);
        void send(rulesPrompt(s));
      }}
    >
      <Icon name="assistant" size={14} />
      {busy ? "Agent working" : "Backtest these rules"}
    </button>
  );
}
