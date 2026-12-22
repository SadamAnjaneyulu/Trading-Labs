"use client";

import { useEffect, useState } from "react";
import { useAgentChat } from "./AgentChat";
import { ErrorNote } from "./ui";
import { Icon } from "./Icon";

const STEP = 8;
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Saved chats, newest first and a few at a time, with a search over titles and questions. */
export function ChatList({ onPick }: { onPick?: () => void }) {
  const { chatId, list, listMore, listErr, unread, loadList, newChat, open } = useAgentChat();
  const [q, setQ] = useState("");
  const [take, setTake] = useState(STEP);

  useEffect(() => {
    const t = setTimeout(() => void loadList(q.trim(), take), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [q, take, loadList]);

  return (
    <nav aria-label="Chats" className="flex min-w-0 flex-col gap-2">
      <button type="button" onClick={() => { newChat(); onPick?.(); }} className="btn justify-center">
        <Icon name="plus" size={14} />
        New chat
      </button>
      <input value={q} onChange={(e) => { setQ(e.target.value); setTake(STEP); }} type="search" aria-label="Search your chats" placeholder="Search chats" className="input" />
      {listErr && <ErrorNote>{listErr}</ErrorNote>}
      {list?.length === 0 && <p className="hint">{q ? "No chat matches." : "Your chats are kept here."}</p>}
      <ul className="flex flex-col gap-0.5">
        {list?.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => { open(c.id); onPick?.(); }}
              aria-current={c.id === chatId ? "true" : undefined}
              className={`w-full cursor-pointer rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-raise ${c.id === chatId ? "bg-raise" : ""}`}
            >
              <span className="block truncate text-[13.5px] text-text" title={c.title}>{c.title}</span>
              <span className="flex items-center gap-1.5 text-[12px] text-mute">
                {(c.busy || unread.has(c.id)) && <span aria-hidden className={`size-1.5 rounded-full bg-accent ${c.busy ? "animate-pulse" : ""}`} />}
                {c.busy ? "Working" : unread.has(c.id) ? "New answer" : when(c.updatedAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {listMore && (
        <button type="button" onClick={() => setTake((t) => t + STEP)} className="btn-ghost btn-sm self-start">
          Show older chats
        </button>
      )}
    </nav>
  );
}
