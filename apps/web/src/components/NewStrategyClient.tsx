"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveStrategy, type StrategyInput } from "@/app/actions";
import { MARKETS } from "@/lib/constants";
import { ChatThread, useAgentChat } from "./AgentChat";
import { useOutput } from "./Output";
import { StrategyForm } from "./StrategyForm";
import { ErrorNote } from "./ui";

const IDEA_EXAMPLE = "Backtest a long-only 15-minute opening range breakout on the NIFTY index, 5-minute bars built from 1-minute data, from 2023-01-01 through 2025-12-31. Use the 9:15–9:30 a.m. India time range and exchange hours only. Enter on the first break above the range, stop at the range low, target twice the initial risk, and close by the end of the regular session. Take at most one trade per session. Use data through 2024-12-31 in sample and hold out 2025. Check data coverage and my saved commission and slippage first. Report both periods separately with the rules frozen on the holdout.";

const EMPTY_STRATEGY = {
  name: "",
  market: "US futures prop",
  stage: "idea",
  backtest: {},
  forward: {},
  validation: {},
} satisfies StrategyInput;

function SaveIdea({ idea }: { idea: string }) {
  const router = useRouter();
  const { log } = useOutput();
  const { setStrategyIdea } = useAgentChat();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      aria-label="Save strategy idea"
      className="panel mb-5 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const fields = new FormData(e.currentTarget);
        const name = String(fields.get("name") ?? "").trim();
        const market = MARKETS.find((value) => value === fields.get("market"));
        const notes = String(fields.get("notes") ?? "").trim();
        if (!name || !market || !notes) return setError("Enter a name, choose a market and include the idea.");
        if (notes.length > 8000) return setError("Shorten the idea to 8,000 characters to save it.");
        setError(null);
        start(async () => {
          try {
            const result = await saveStrategy({ ...EMPTY_STRATEGY, name, market, notes });
            if (!result.ok) return setError(result.error);
            log(`Created strategy: ${name}`);
            setStrategyIdea(null);
            router.replace(`/app/strategies/${result.data.id}?created=1`);
          } catch {
            setError("Could not save the strategy. Try again.");
          }
        });
      }}
    >
      <div>
        <h2 className="panel-title">Save as strategy</h2>
        <p className="hint">This creates an Idea stage record and keeps your request in its notes. Backtest runs stay in the research ledger.</p>
      </div>
      <fieldset className="space-y-3" disabled={pending}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="field">
            Strategy name
            <input className="input" name="name" required maxLength={120} autoFocus />
          </label>
          <label className="field">
            Market
            <select className="input" name="market" required defaultValue="">
              <option value="" disabled>Choose a market</option>
              {MARKETS.map((market) => <option key={market}>{market}</option>)}
            </select>
          </label>
        </div>
        <label className="field">
          Idea notes
          <textarea className="input" name="notes" rows={4} required maxLength={8000} defaultValue={idea} />
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary">{pending ? "Saving" : "Save idea"}</button>
          <button type="button" className="btn-ghost" onClick={() => setStrategyIdea(null)}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}

export function NewStrategyClient({ agent }: { agent: "ready" | "unconfigured" | "restricted" }) {
  const { strategyIdea } = useAgentChat();
  return (
    <div className="space-y-4">
      {strategyIdea && <SaveIdea key={strategyIdea} idea={strategyIdea} />}
      {agent === "ready" ? (
        <section aria-label="Research agent" className="panel">
          <p className="hint mb-3">
            Ask the agent to check data coverage and execution costs. Set the split and freeze the rules before testing out of sample.
          </p>
          <ChatThread ideaExample={IDEA_EXAMPLE} />
        </section>
      ) : (
        <p className="hint">
          {agent === "restricted" ? "The research agent is available to desk admins." : "The research agent needs a model key."}
        </p>
      )}
      <details className="panel" open={agent !== "ready" && !strategyIdea}>
        <summary className="cursor-pointer font-medium">Enter strategy manually</summary>
        <div className="mt-4"><StrategyForm init={EMPTY_STRATEGY} agent={agent === "ready"} /></div>
      </details>
    </div>
  );
}
