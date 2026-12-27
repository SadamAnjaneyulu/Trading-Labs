"use client";

import { useEffect, useState } from "react";
import { ChatThread, useAgentChat } from "./AgentChat";
import { ChatList } from "./ChatList";
import { Icon } from "./Icon";
import { Empty } from "./ui";

export function AssistantClient({ ready }: { ready: boolean }) {
  if (!ready)
    return (
      <div className="panel max-w-3xl">
        <Empty title="The research agent needs a model key">
          Set GROQ_API_KEY or GEMINI_API_KEY in the Vercel web project, then redeploy.
        </Empty>
      </div>
    );
  return <Chats />;
}

function Chats() {
  const { chatId, open } = useAgentChat();
  const [listing, setListing] = useState(false);

  // The address names the chat on screen, so a reload or a bookmark opens it again.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("chat");
    if (id) open(id);
  }, [open]);
  useEffect(() => {
    window.history.replaceState(null, "", chatId ? `?chat=${chatId}` : window.location.pathname);
  }, [chatId]);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
      <div className="lg:sticky lg:top-[4.5rem]">
        <button type="button" onClick={() => setListing((l) => !l)} aria-expanded={listing} className="btn w-full justify-center lg:hidden">
          <Icon name="log" size={14} />
          {listing ? "Hide chats" : "Your chats"}
        </button>
        <div className={`${listing ? "mt-3" : "hidden"} rounded-[10px] border border-line bg-panel p-3 lg:mt-0 lg:block`} style={{ boxShadow: "var(--shadow-panel)" }}>
          <ChatList onPick={() => setListing(false)} />
        </div>
      </div>
      <div className="min-w-0"><ChatThread /></div>
    </div>
  );
}
