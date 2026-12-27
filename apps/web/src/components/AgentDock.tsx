"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ChatThread, NEW_STRATEGY_PATH, useAgentChat } from "./AgentChat";
import { ChatList } from "./ChatList";
import { Icon } from "./Icon";

/** These pages show the shared conversation directly. */
const onOwnPage = (path: string) => path === "/app/assistant" || path === NEW_STRATEGY_PATH;

/** In the top bar of every page. Its words say when an answer is on the way or waiting. */
export function AgentButton() {
  const path = usePathname();
  const { running, msgs, unread, dockOpen, setDockOpen } = useAgentChat();
  if (onOwnPage(path)) return null;
  return (
    <button
      type="button"
      onClick={() => setDockOpen(!dockOpen)}
      className="btn-primary h-9 !px-3 sm:!px-3.5"
      aria-label="Open the research agent"
      aria-expanded={dockOpen}
    >
      {running > 0 ? (
        <span aria-hidden className="size-2 flex-none animate-pulse rounded-full bg-on-accent" />
      ) : (
        <Icon name="assistant" size={15} className="flex-none" />
      )}
      <span className="hidden sm:inline">
        {running > 1 ? `Agent working on ${running} chats` : running ? "Agent working" : unread.size ? "New answer" : msgs.length ? "Back to the agent" : "Ask the agent"}
      </span>
      {unread.size > 0 && running === 0 && (
        <span aria-hidden className="size-2 flex-none rounded-full bg-on-accent sm:hidden" />
      )}
    </button>
  );
}

/** The research agent as a side panel over any page. */
export function AgentDock() {
  const path = usePathname();
  const { newChat, running, dockOpen: open, setDockOpen: setOpen } = useAgentChat();
  const [listing, setListing] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (onOwnPage(path) || !open) return null;

  return (
    <aside
      aria-label="Agent"
      className="dock-in fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line-strong bg-panel sm:w-[500px]"
      style={{ boxShadow: "var(--shadow-dock)" }}
    >
      <div className="flex items-center gap-1.5 border-b border-line bg-desk/70 px-4 py-2.5">
        <span className="grid size-7 flex-none place-items-center rounded-[7px] bg-accent-soft text-accent">
          <Icon name="assistant" size={15} />
        </span>
        <div className="min-w-0 flex-1 pl-1">
          <h2 className="flex items-center gap-2 text-[15px] font-bold leading-tight tracking-[-0.01em]">
            Agent
            {running > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-px text-[11.5px] font-semibold text-accent">
                <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-accent" />
                Working
              </span>
            )}
          </h2>
        </div>
        {!listing && (
          <button type="button" onClick={newChat} className="btn-ghost btn-sm !px-2.5">
            <Icon name="plus" size={14} />
            New chat
          </button>
        )}
        <button
          type="button"
          onClick={() => setListing((l) => !l)}
          aria-expanded={listing}
          className={`btn-ghost btn-sm !px-2.5 ${listing ? "!bg-raise !text-text" : ""}`}
        >
          <Icon name="log" size={14} />
          Chats
        </button>
        <Link href="/app/assistant" onClick={() => setOpen(false)} className="btn-ghost btn-sm !px-2.5" aria-label="Open the agent full page" title="Full page">
          <Icon name="expand" size={14} />
          <span className="hidden sm:inline">Full page</span>
        </Link>
        <button type="button" onClick={() => setOpen(false)} className="btn-ghost btn-sm !px-2" aria-label="Close the research agent" title="Close (Esc)">
          <Icon name="close" size={15} />
        </button>
      </div>
      {listing ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ChatList onPick={() => setListing(false)} />
        </div>
      ) : (
        <ChatThread compact />
      )}
    </aside>
  );
}
