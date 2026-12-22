"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Mark } from "./Brand";
import { Icon, type IconName } from "./Icon";

type Item = { href: string; label: string; icon: IconName; admin?: boolean };

export const NAV: { group: string; items: Item[] }[] = [
  {
    group: "Trade",
    items: [
      { href: "/app", label: "Desk", icon: "status" },
      { href: "/app/live", label: "Live", icon: "live" },
      { href: "/app/paper", label: "Paper trading", icon: "funded" },
    ],
  },
  {
    group: "Research",
    items: [
      { href: "/app/pipeline", label: "Pipeline", icon: "pipeline" },
      { href: "/app/charts", label: "Research charts", icon: "live" },
      { href: "/app/strategies", label: "Strategies", icon: "strategies" },
      { href: "/app/assistant", label: "Agent", icon: "assistant" },
      { href: "/app/runs", label: "Runs", icon: "lab" },
    ],
  },
  {
    group: "Validate",
    items: [
      { href: "/app/lab", label: "Performance", icon: "lab" },
      { href: "/app/validate", label: "Robustness", icon: "validate" },
      { href: "/app/gates", label: "Gates", icon: "gates" },
    ],
  },
  { group: "Prop", items: [{ href: "/app/prop", label: "Prop desk", icon: "prop" }, { href: "/app/funded", label: "Prop sim", icon: "funded" }] },
  {
    group: "Data",
    items: [
      { href: "/app/data", label: "Data", icon: "data" },
      { href: "/app/crypto", label: "Crypto order book", icon: "live" },
      { href: "/app/groww", label: "Groww live", icon: "live", admin: true },
    ],
  },
];

const isActive = (path: string, href: string) => (href === "/app" ? path === "/app" : path === href || path.startsWith(href + "/"));

function NavList({ path, showGroww, onNavigate }: { path: string; showGroww: boolean; onNavigate?: () => void }) {
  return (
    <div className="flex flex-col gap-5">
      {NAV.map((g) => (
        <div key={g.group}>
          <p className="px-2.5 pb-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-mute">{g.group}</p>
          <ul className="flex flex-col gap-0.5">
            {g.items.filter((i) => !i.admin || showGroww).map((i) => {
              const on = isActive(path, i.href);
              return (
                <li key={i.href}>
                  <Link
                    href={i.href}
                    onClick={onNavigate}
                    aria-current={on ? "page" : undefined}
                    className={`relative flex items-center gap-2.5 rounded-[6px] px-2.5 py-[7px] text-[14px] transition-colors ${
                      on ? "bg-raise text-text" : "text-dim hover:bg-raise/60 hover:text-text"
                    }`}
                  >
                    {on && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[2px] rounded-full bg-accent" />}
                    <Icon name={i.icon} className={on ? "text-accent" : "text-mute"} />
                    {i.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Account({ user, signOutAction, path, onNavigate }: { user: { name: string; email: string }; signOutAction: () => Promise<void>; path: string; onNavigate?: () => void }) {
  const initial = (user.name || user.email || "?").trim().charAt(0).toUpperCase();
  return (
    <div className="border-t border-line pt-3">
      <Link
        href="/app/settings"
        onClick={onNavigate}
        aria-current={isActive(path, "/app/settings") ? "page" : undefined}
        className={`flex items-center gap-2.5 rounded-[6px] px-2.5 py-2 transition-colors hover:bg-raise/60 ${isActive(path, "/app/settings") ? "bg-raise" : ""}`}
      >
        <span aria-hidden className="grid size-7 flex-none place-items-center rounded-full border border-line bg-desk text-[12px] font-semibold text-accent">
          {initial}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-text">{user.name || "Your account"}</span>
          <span className="block truncate text-[12px] text-mute">{user.email || "Settings and backup"}</span>
        </span>
        <Icon name="settings" size={16} className="text-mute" />
      </Link>
      <form action={signOutAction}>
        <button type="submit" className="mt-1 flex w-full cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-2 text-[13px] text-dim transition-colors hover:bg-raise/60 hover:text-text">
          <Icon name="signout" size={16} className="text-mute" />
          Sign out
        </button>
      </form>
    </div>
  );
}

export function Sidebar({ user, signOutAction, showGroww = false }: { user: { name: string; email: string }; signOutAction: () => Promise<void>; showGroww?: boolean }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      {/* phones and small tablets: a top bar with a menu */}
      <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-desk/95 px-4 backdrop-blur md:hidden">
        <Link href="/app" className="inline-flex items-center gap-2.5 text-[15px] font-semibold">
          <Mark size={22} />
          Trading Labs
        </Link>
        <button type="button" className="btn btn-sm" aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen((o) => !o)}>
          {open ? "Close" : "Menu"}
        </button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
          <nav id="mobile-nav" aria-label="Main" className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-6 overflow-y-auto border-r border-line bg-desk p-4">
            <span className="inline-flex items-center gap-2.5 px-1 text-[15px] font-semibold">
              <Mark size={22} />
              Trading Labs
            </span>
            <NavList path={path} showGroww={showGroww} onNavigate={() => setOpen(false)} />
            <div className="mt-auto">
              <Account user={user} signOutAction={signOutAction} path={path} onNavigate={() => setOpen(false)} />
            </div>
          </nav>
        </div>
      )}

      {/* desktop: a fixed rail */}
      <nav aria-label="Main" className="sticky top-0 hidden h-screen w-60 flex-none flex-col gap-7 overflow-y-auto border-r border-line bg-desk px-3 py-5 md:flex">
        <Link href="/app" className="inline-flex items-center gap-2.5 px-2.5 text-[15px] font-semibold tracking-[-0.01em]">
          <Mark size={22} />
          Trading Labs
        </Link>
        <NavList path={path} showGroww={showGroww} />
        <div className="mt-auto">
          <Account user={user} signOutAction={signOutAction} path={path} />
        </div>
      </nav>
    </>
  );
}
