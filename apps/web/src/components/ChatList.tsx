"use client";

import { useEffect, useState } from "react";
import { useAgentChat } from "./AgentChat";
import { ErrorNote } from "./ui";
import { Icon } from "./Icon";

const STEP = 8;
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Saved chats, newest first and a few at a time, with a search over titles and questions. */
export function ChatList({ onPick }: { onPick?: () => void }) {
  const { chatId, list, listMore, listErr, unread, loadList, newChat, open, remove } = useAgentChat();
  const [asking, setAsking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** Hidden at once, before the server answers. */
  const [gone, setGone] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [take, setTake] = useState(STEP);

  useEffect(() => {
    const t = setTimeout(() => void loadList(q.trim(), take), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [q, take, loadList]);

  return (
    <nav aria-label="Chats" className="flex min-w-0 flex-col gap-2.5">
      <button type="button" onClick={() => { newChat(); onPick?.(); }} className="btn-primary w-full justify-center">
        <Icon name="plus" size={15} />
        New chat
      </button>
      <div className="relative flex items-center">
        <Icon name="search" size={14} className="pointer-events-none absolute left-3 text-mute" />
        <input value={q} onChange={(e) => { setQ(e.target.value); setTake(STEP); }} type="search" aria-label="Search your chats" placeholder="Search chats" className="input !h-9 !pl-8 !text-[14px]" />
      </div>
      {listErr && <ErrorNote>{listErr}</ErrorNote>}
      {list?.length === 0 && <p className="rounded-[8px] border border-dashed border-line px-3 py-4 text-center text-[13.5px] text-mute">{q ? "No chat matches." : "Your chats are kept here."}</p>}
      <ul className="flex flex-col gap-1">
        {list?.map((c) => {
          const active = c.id === chatId;
          return (
            <li key={c.id} hidden={c.id === gone}>
              <div
                className={`group relative flex items-center rounded-[8px] border transition-colors ${
                  active ? "border-accent/40 bg-accent-soft/60" : "border-transparent hover:bg-raise"
                }`}
              >
                {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-accent" />}
                <button
                  type="button"
                  onClick={() => { open(c.id); onPick?.(); }}
                  aria-current={active ? "true" : undefined}
                  className="min-w-0 flex-1 cursor-pointer px-3 py-2 text-left"
                >
                  <span id={`chat-${c.id}`} className={`block truncate text-[14.5px] ${active ? "font-semibold text-accent" : "font-medium text-text"}`} title={c.title}>{c.title}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-mute">
                    {(c.busy || unread.has(c.id)) && <span aria-hidden className={`size-1.5 rounded-full bg-accent ${c.busy ? "animate-pulse" : ""}`} />}
                    {c.busy ? "Working" : unread.has(c.id) ? "New answer" : when(c.updatedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => { setAsking(c.id); setFailed(null); }}
                  aria-label="Delete this chat"
                  aria-describedby={`chat-${c.id}`}
                  title="Delete chat"
                  className="mr-1 grid size-7 flex-none cursor-pointer place-items-center rounded-[6px] text-mute opacity-70 transition-opacity hover:bg-loss-soft hover:text-loss hover:opacity-100 group-hover:opacity-100"
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
              {asking === c.id && (
                <div role="group" aria-label="Confirm delete" className="mt-1 rounded-[8px] border border-loss/35 bg-loss-soft/70 px-3 py-2.5">
                  <p className="text-[13.5px] text-loss">Delete this chat for good? Tests it ran stay under Runs and still count as tries.{c.busy ? " The answer in progress stops." : ""}</p>
                  {failed === c.id && <div className="mt-2"><ErrorNote>It could not be deleted. Try again.</ErrorNote></div>}
                  <div className="mt-2 flex gap-2">
                    <button type="button" onClick={async () => { setGone(c.id); if (await remove(c.id)) return setAsking(null); setGone(null); setFailed(c.id); }} className="btn-danger btn-sm !bg-loss !text-white">Delete</button>
                    <button type="button" onClick={() => setAsking(null)} className="btn btn-sm">Keep</button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {listMore && (
        <button type="button" onClick={() => setTake((t) => t + STEP)} className="btn-ghost btn-sm self-start">
          Show older chats
        </button>
      )}
    </nav>
  );
}
