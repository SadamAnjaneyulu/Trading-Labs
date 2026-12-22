"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAgentChat } from "./AgentChat";

/** The first thing on the Desk: say an idea in plain words and it goes to the agent as a fresh chat. */
export function IdeaBox({ agent }: { agent: boolean }) {
  const router = useRouter();
  const { send } = useAgentChat();
  const [text, setText] = useState("");
  if (!agent)
    return (
      <section className="panel flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="text-[20px] font-semibold">What do you want to test?</h2><p className="mt-1 text-dim">Write the idea and its rules in the form.</p></div>
        <Link href="/app/strategies/new" className="btn-primary">Fill in the form</Link>
      </section>
    );
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (send(text, { fresh: true })) router.push("/app/assistant"); }}>
      <label className="block text-[20px] font-semibold">What do you want to test?
        <textarea
          className="input mt-3 min-h-24 !text-[16px]" rows={3} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="Say it in your own words. For example: on Nifty, what does each 5 minutes from 9:15 to 3:30 return on average over the past 3 years?"
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!text.trim()}>Test this idea</button>
        <Link href="/app/strategies/new" className="btn">Fill in a form</Link>
        <p className="text-[14.5px] text-mute">Each idea starts a new chat. The agent does not see your earlier results.</p>
      </div>
    </form>
  );
}
