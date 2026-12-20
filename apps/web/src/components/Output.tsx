"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

type Line = { at: string; text: string };
type Ctx = { log: (line: string) => void };
const OutputCtx = createContext<Ctx>({ log: () => {} });

export const useOutput = () => useContext(OutputCtx);

/**
 * Activity log docked at the bottom of every app page. Each tool writes one line for what it did and
 * what came back, so a run can be read back later in the session. It starts collapsed with the latest
 * line visible, and opens to the full history. Lines live in this tab only and are never stored.
 */
export function OutputProvider({ children }: { children: React.ReactNode }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const box = useRef<HTMLOListElement>(null);

  const log = useCallback((text: string) => {
    const at = new Date().toTimeString().slice(0, 8);
    setLines((l) => [...l.slice(-400), { at, text }]);
    setUnseen((n) => n + 1);
  }, []);

  useEffect(() => {
    if (open) setUnseen(0);
    if (open && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, open]);

  const last = lines.at(-1);
  return (
    <OutputCtx.Provider value={{ log }}>
      {children}
      <section aria-label="Activity log" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-desk/95 backdrop-blur md:left-60">
        <div className="flex h-10 items-center gap-3 px-4 sm:px-6 md:px-10">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="activity-log"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left text-[13px]"
          >
            <Icon name="log" size={16} className="flex-none text-mute" />
            <span className="flex-none font-medium text-dim">Activity</span>
            {!open && unseen > 0 && (
              <span className="num flex-none rounded-full bg-accent-soft px-1.5 text-[11px] text-accent">{unseen}</span>
            )}
            <span className={`min-w-0 truncate text-[12px] text-mute ${last ? "num" : ""}`}>
              {last ? `${last.at}  ${last.text}` : "Results from every tool appear here."}
            </span>
            <Icon name="chevron" size={16} className={`ml-auto flex-none text-mute transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          {open && lines.length > 0 && (
            <button type="button" className="btn-ghost btn-sm flex-none" onClick={() => setLines([])}>
              Clear
            </button>
          )}
        </div>
        {open && (
          <ol id="activity-log" ref={box} className="max-h-48 overflow-auto px-4 pb-3 font-mono text-[12px] leading-relaxed sm:px-6 md:px-10">
            {lines.length === 0 ? (
              <li className="text-mute">Nothing yet in this session. Saves, runs and errors are listed here as they happen.</li>
            ) : (
              lines.map((l, i) => (
                <li key={i} className="flex gap-3 whitespace-pre-wrap break-words text-dim">
                  <span className="flex-none text-mute">{l.at}</span>
                  <span>{l.text}</span>
                </li>
              ))
            )}
          </ol>
        )}
      </section>
    </OutputCtx.Provider>
  );
}
