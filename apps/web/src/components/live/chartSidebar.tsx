"use client";

import { useEffect, useRef, useState } from "react";
import { GROUPS, TOOL_NAMES, type Tool } from "@/lib/live/drawings";

const ICONS: Record<string, string> = {
  cursor: "M5 3l10 8-4.5.5 2.5 5-2 1-2.5-5L5 15.5z",
  trend: "M4 16L16 4M3.5 16.5h1M15.5 3.5h1",
  ray: "M3 16L17 4M13 4h4v4",
  extended: "M2 17L18 3M7 13h.01M13 7h.01",
  arrow: "M4 16L16 4M9 4h7v7",
  level: "M2 10h16M8 8v4",
  vline: "M10 2v16M8 9h4",
  channel: "M3 13L13 3M7 17L17 7",
  fib: "M3 4h14M3 8h14M3 11h14M3 16h14",
  box: "M4 5h12v10H4z",
  text: "M5 5h10M10 5v11",
  brush: "M3 15c3-7 5 2 8-4s3-6 6-5",
  long: "M3 14h14M3 10h14M10 7V2M7.5 4.5L10 2l2.5 2.5",
  short: "M3 6h14M3 10h14M10 13v5M7.5 15.5L10 18l2.5-2.5",
  ruler: "M3 13l10-10 4 4-10 10zM7 9l2 2M10 6l2 2",
  magnet: "M5 3v7a5 5 0 0010 0V3M5 6h3M12 6h3M8 3v7a2 2 0 004 0V3",
  lock: "M5 9h10v8H5zM7 9V6a3 3 0 016 0v3",
  eye: "M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5zM10 8.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z",
  undo: "M7 6L3 10l4 4M3 10h9a5 5 0 015 5",
  remove: "M5 6h10M8 6V4h4v2M6 6l1 10h6l1-10",
  clear: "M4 4l12 12M16 4L4 16",
};

export function Icon({ name }: { name: string }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICONS[name]} /></svg>;
}

const square = (on?: boolean) => `flex h-9 w-9 flex-none cursor-pointer items-center justify-center rounded-[var(--r-ctl)] disabled:cursor-default disabled:opacity-30 ${on ? "bg-accent-soft text-accent" : "text-dim hover:bg-raise hover:text-text"}`;

function Action({ icon, label, on, onClick, disabled }: { icon: string; label: string; on?: boolean; onClick: () => void; disabled?: boolean }) {
  return <button type="button" title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick} className={square(on)}><Icon name={icon} /></button>;
}

export type SidebarProps = {
  tool: Tool; pick: (t: Tool) => void;
  magnet: boolean; locked: boolean; hidden: boolean; toggle: (which: "magnet" | "locked" | "hidden") => void;
  canUndo: boolean; undo: () => void; selected: boolean; remove: () => void; count: number; clear: () => void;
};

/** The drawing tools down the left of the chart, grouped like a trading terminal's. */
export function ChartSidebar(p: SidebarProps) {
  const [open, setOpen] = useState("");
  const [at, setAt] = useState(0);
  const [last, setLast] = useState<Record<string, Tool>>({});
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(""); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(""); };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  const choose = (group: string, t: Tool) => { setLast((old) => ({ ...old, [group]: t })); setOpen(""); p.pick(t); };
  const group = GROUPS.find((g) => g.name === open);
  return (
    <div ref={root} className="relative flex-none">
      <div role="toolbar" aria-label="Drawing tools" aria-orientation="vertical"
        className="flex h-full w-[52px] flex-col items-center gap-1 overflow-y-auto border-r border-line bg-desk py-2 [scrollbar-width:none] max-sm:w-[46px]">
        {GROUPS.map((g) => {
          const shown = g.tools.includes(p.tool) ? p.tool : last[g.name] ?? g.tools[0];
          return (
            <div key={g.name} className="relative flex-none">
              <Action icon={shown} label={TOOL_NAMES[shown]} on={p.tool === shown} onClick={() => choose(g.name, shown)} />
              {g.tools.length > 1 && (
                <button type="button" aria-label={`More: ${g.name}`} title={`More: ${g.name}`} aria-expanded={open === g.name}
                  onClick={(e) => { setAt(e.currentTarget.parentElement!.offsetTop - (e.currentTarget.closest("[role=toolbar]")?.scrollTop ?? 0)); setOpen(open === g.name ? "" : g.name); }}
                  className="absolute -bottom-0.5 -right-1.5 flex h-4 w-4 cursor-pointer items-center justify-center rounded-[2px] text-mute hover:bg-raise hover:text-text">
                  <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden><path d="M2 1l4 3-4 3" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
                </button>
              )}
            </div>
          );
        })}
        <span className="my-1 h-px w-7 flex-none bg-line" />
        <Action icon="magnet" label="Magnet: snap to the candle’s prices" on={p.magnet} onClick={() => p.toggle("magnet")} />
        <Action icon="lock" label="Lock drawings" on={p.locked} onClick={() => p.toggle("locked")} />
        <Action icon="eye" label={p.hidden ? "Show drawings" : "Hide drawings"} on={p.hidden} onClick={() => p.toggle("hidden")} />
        <Action icon="undo" label="Undo" disabled={!p.canUndo} onClick={p.undo} />
        <Action icon="remove" label="Delete the selected drawing" disabled={!p.selected} onClick={p.remove} />
        <Action icon="clear" label="Delete all drawings" disabled={!p.count} onClick={p.clear} />
      </div>
      {group && (
        <div role="menu" aria-label={group.name} style={{ top: Math.max(4, at) }}
          className="absolute left-full z-30 ml-1 w-max min-w-[230px] rounded-[var(--r-pane)] border border-line-strong bg-panel p-1 shadow-pop">
          <p className="px-2.5 py-1 text-caption font-semibold uppercase tracking-wide text-mute">{group.name}</p>
          {group.tools.map((t) => (
            <button key={t} type="button" role="menuitem" onClick={() => choose(group.name, t)}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-[var(--r-ctl)] px-2.5 py-2 text-left text-label ${p.tool === t ? "bg-accent-soft font-semibold text-accent" : "text-text hover:bg-raise"}`}>
              <Icon name={t} />{TOOL_NAMES[t]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
