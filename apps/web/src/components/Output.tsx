"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

type Ctx = { log: (line: string) => void };
const OutputCtx = createContext<Ctx>({ log: () => {} });

export const useOutput = () => useContext(OutputCtx);

/** Bottom output console, like a run log. Every tool writes what it did and what came back. */
export function OutputProvider({ children }: { children: React.ReactNode }) {
  const [lines, setLines] = useState<string[]>(["Ready."]);
  const [open, setOpen] = useState(true);
  const pre = useRef<HTMLPreElement>(null);
  const log = useCallback((line: string) => {
    const ts = new Date().toTimeString().slice(0, 8);
    setLines((l) => [...l.slice(-400), `[${ts}] ${line}`]);
  }, []);
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [lines, open]);
  return (
    <OutputCtx.Provider value={{ log }}>
      {children}
      <section aria-label="Output" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-desk md:left-56">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex w-full items-center justify-between px-5 py-2 text-left text-[13px] font-semibold text-dim"
        >
          <span>Output</span>
          <span className="font-normal text-mute">{open ? "Hide" : "Show"}</span>
        </button>
        {open && (
          <pre ref={pre} className="h-36 overflow-auto whitespace-pre-wrap break-words px-5 pb-3 font-mono text-[12px] leading-relaxed text-dim">
            {lines.join("\n")}
          </pre>
        )}
      </section>
    </OutputCtx.Provider>
  );
}
