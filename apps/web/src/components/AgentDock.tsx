"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ChatThread, NEW_STRATEGY_PATH, useAgentChat } from "./AgentChat";
import { ChatList } from "./ChatList";
import { Icon } from "./Icon";

/** The research agent docked beside every app page: a button at the bottom right opens it as a side panel. */
export function AgentDock() {
  const path = usePathname();
  const { running, msgs, unread, newChat, dockOpen: open, setDockOpen: setOpen } = useAgentChat();
  const [listing, setListing] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  // These pages show the shared conversation directly.
  if (path === "/app/assistant" || path === NEW_STRATEGY_PATH) return null;

  return (
    <>
      {!open && path !== "/app/charts" && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="btn-primary fixed bottom-16 right-4 z-30 shadow-lg md:bottom-20 md:right-6"
          aria-label="Open the research agent"
        >
          <Icon name="assistant" size={16} />
          {running > 1 ? `Agent working on ${running} chats` : running ? "Agent working" : unread.size ? "New answer" : msgs.length ? "Back to the agent" : "Ask the agent"}
        </button>
      )}
      {open && (
        <aside
          aria-label="Agent"
          className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-desk shadow-2xl sm:w-[480px]"
        >
          <div className="flex items-center gap-2 border-b border-line px-4 py-3">
            <Icon name="assistant" size={16} className="text-accent" />
            <h2 className="flex-1 text-[15px] font-semibold">Agent</h2>
            {!listing && (
              <button type="button" onClick={newChat} className="btn-ghost btn-sm">
                <Icon name="plus" size={14} />
                New chat
              </button>
            )}
            <button type="button" onClick={() => setListing((l) => !l)} aria-expanded={listing} className="btn-ghost btn-sm">
              <Icon name="log" size={14} />
              Chats
            </button>
            <Link href="/app/assistant" onClick={() => setOpen(false)} className="btn-ghost btn-sm" aria-label="Open the agent full page">
              <Icon name="expand" size={14} />
              Full page
            </Link>
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost btn-sm" aria-label="Close the research agent">
              <Icon name="close" size={14} />
            </button>
          </div>
          {listing ? <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3"><ChatList onPick={() => setListing(false)} /></div> : <ChatThread compact />}
        </aside>
      )}
    </>
  );
}
