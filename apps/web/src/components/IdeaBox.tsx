"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAgentChat } from "./AgentChat";

import { Icon } from "./Icon";

const EXAMPLES = [
  "NIFTY 5m average return by slot (last 3y)",
  "BTCUSDT 15m opening range breakout, 2R target",
  "Bank Nifty gap fade after >0.6% open",
];

/** The first thing on the Desk: say an idea in plain words and it goes to the agent as a fresh chat. */
export function IdeaBox({ agent }: { agent: boolean }) {
  const router = useRouter();
  const { send } = useAgentChat();
  const [text, setText] = useState("");
  const submit = (value = text) => {
    const clean = value.trim();
    if (!clean) return;
    if (send(clean, { fresh: true })) router.push("/app/assistant");
  };
  if (!agent)
    return (
      <section className="panel flex flex-wrap items-center justify-between gap-4 border-l-[4px] border-l-accent">
        <div>
          <h2 className="text-[20px] font-bold tracking-[-0.015em]">What do you want to test?</h2>
          <p className="mt-1 text-[15px] text-dim">Write the idea, mechanism and rules in the strategy form.</p>
        </div>
        <Link href="/app/strategies/new" className="btn-primary">
          <Icon name="plus" size={16} />
          Fill in the form
        </Link>
      </section>
    );
  return (
    <form
      className="panel relative overflow-hidden border-line-strong/80"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-accent via-accent/60 to-transparent" />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor="desk-idea" className="text-[20px] font-bold tracking-[-0.015em] text-text">
          What do you want to test?
        </label>
        <span className="hidden items-center gap-1.5 text-[13px] text-mute sm:inline-flex">
          <kbd className="kbd">⌘↵</kbd> runs a fresh chat
        </span>
      </div>
      <textarea
        id="desk-idea"
        className="input mt-3 min-h-[5.5rem] resize-y bg-desk/50 !text-[15.5px]"
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Describe an instrument, timeframe, entry, stop and target. Example: on Nifty, what does each 5 minutes from 9:15 to 3:30 return on average over the past 3 years?"
      />
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[13px] font-medium text-mute">Try:</span>
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => setText(ex)}
            className="chip cursor-pointer transition-colors hover:border-accent/50 hover:bg-accent-soft hover:text-accent"
          >
            {ex}
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-line-soft pt-3.5">
        <button type="submit" className="btn-primary" disabled={!text.trim()}>
          <Icon name="play" size={14} />
          Test this idea
        </button>
        <Link href="/app/strategies/new" className="btn">
          Fill in a form
        </Link>
        <p className="ml-auto text-[13.5px] text-mute">Each idea starts a fresh chat with no memory of earlier runs.</p>
      </div>
    </form>
  );
}
