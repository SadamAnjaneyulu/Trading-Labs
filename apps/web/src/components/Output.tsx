"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

type Line = { at: string; text: string };
type Ctx = { log: (line: string) => void; lines: Line[]; unseen: number; seen: () => void; clear: () => void };
const nothing = () => {};
const OutputCtx = createContext<Ctx>({ log: nothing, lines: [], unseen: 0, seen: nothing, clear: nothing });

export const useOutput = () => useContext(OutputCtx);

/**
 * Activity log, opened from the account menu. Each tool writes one line for what it did and what came
 * back, so a run can be read back later in the session. Lines live in this tab only and are never stored.
 */
export function OutputProvider({ children }: { children: React.ReactNode }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [unseen, setUnseen] = useState(0);
  const log = useCallback((text: string) => {
    const at = new Date().toTimeString().slice(0, 8);
    setLines((l) => [...l.slice(-400), { at, text }]);
    setUnseen((n) => n + 1);
  }, []);
  const seen = useCallback(() => setUnseen(0), []);
  const clear = useCallback(() => setLines([]), []);
  const value = useMemo(() => ({ log, lines, unseen, seen, clear }), [log, lines, unseen, seen, clear]);
  return <OutputCtx.Provider value={value}>{children}</OutputCtx.Provider>;
}

/** Newest first, so the latest result shows without scrolling. */
export function ActivityLog() {
  const { lines, clear } = useOutput();
  if (!lines.length) return <p className="hint px-2 pb-2">Nothing yet in this session. Saves, runs and errors are listed here as they happen.</p>;
  return (
    <div className="px-2 pb-2">
      <ol className="max-h-64 space-y-1.5 overflow-auto text-[14px] leading-snug">
        {[...lines].reverse().map((l, i) => (
          <li key={lines.length - i} className="break-words"><span className="num text-mute">{l.at}</span> {l.text}</li>
        ))}
      </ol>
      <button type="button" className="btn-ghost btn-sm mt-1" onClick={clear}>Clear</button>
    </div>
  );
}
