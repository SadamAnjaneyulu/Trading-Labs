"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { findPages, locate, SECTIONS, SETTINGS } from "@/lib/nav";
import { readTheme, saveTheme, THEMES, type Theme } from "@/lib/theme";
import { findInstruments } from "@/lib/markets";
import { useShareSearch } from "./StockSearch";
import { AgentButton } from "./AgentDock";
import { Mark } from "./Brand";
import { Icon } from "./Icon";
import { ActivityLog, useOutput } from "./Output";

type User = { name: string; email: string };

/** Closes a menu on Escape or a press outside it. */
function useDismiss(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(close);
  done.current = close;
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && done.current();
    const press = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) done.current(); };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", press);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", press); };
  }, [open]);
  return box;
}

export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => setTheme(readTheme()), []);
  return (
    <fieldset>
      <legend className="mb-2 text-[13px] font-semibold tracking-[0.02em] text-mute">Theme</legend>
      <div className="grid grid-cols-3 gap-1 rounded-[8px] border border-line bg-desk p-1">
        {THEMES.map(([value, label]) => (
          <label
            key={value}
            className={`flex min-h-8 cursor-pointer items-center justify-center rounded-[6px] px-2 text-[13.5px] transition-[background-color,color,box-shadow] ${
              theme === value ? "bg-panel font-semibold text-accent shadow-xs ring-1 ring-line" : "text-dim hover:text-text"
            }`}
          >
            <input type="radio" name="theme" value={value} checked={theme === value} className="sr-only" onChange={() => { setTheme(value); saveTheme(value); }} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Search({ admin }: { admin: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useDismiss(open, () => setOpen(false));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  const { hits } = useShareSearch(open ? text : "");
  const found = useMemo(() => {
    const instruments = text.trim() ? findInstruments(text).slice(0, 5).map((i) => ({ href: `/app/markets?at=${i.venue}:${i.symbol}`, label: i.label, section: "Instrument" })) : [];
    const shares = hits.slice(0, 6).map((s) => ({ href: `/app/markets?at=india:${encodeURIComponent(s.code)}`, label: `${s.symbol} · ${s.name}`, section: "Stock" }))
      .filter((s) => !instruments.some((i) => i.href === s.href));
    return [...findPages(text, admin), ...instruments, ...shares];
  }, [text, admin, hits]);
  const go = (href: string) => { setOpen(false); setText(""); setAt(0); router.push(href); };
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label="Find a page or instrument" onClick={() => setOpen(true)} className="btn-ghost !px-2.5 lg:hidden"><Icon name="search" /></button>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden h-9 w-64 cursor-pointer items-center gap-2 rounded-[7px] border border-line bg-desk px-3 text-left text-[14px] text-mute transition-colors hover:border-line-strong hover:text-dim lg:flex"
      >
        <Icon name="search" size={15} className="flex-none" />
        <span className="min-w-0 flex-1 truncate">Find page or instrument</span>
        <kbd className="kbd flex-none">⌘K</kbd>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Find a page or instrument"
          className="pop-in fixed inset-x-3 top-2 z-50 rounded-[10px] border border-line-strong bg-panel p-2 sm:absolute sm:inset-x-auto sm:right-0 sm:top-0 sm:w-[27rem]"
          style={{ boxShadow: "var(--shadow-pop)" }}
        >
          <div className="relative flex items-center">
            <Icon name="search" size={15} className="pointer-events-none absolute left-3 text-mute" />
            <input
              ref={input}
              className="input !pl-9 !pr-14"
              placeholder="Try: greeks, smile, Bank Nifty"
              aria-label="Find a page or instrument"
              value={text}
              onChange={(e) => { setText(e.target.value); setAt(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => Math.max(0, Math.min(found.length - 1, n + (e.key === "ArrowDown" ? 1 : -1)))); }
                if (e.key === "Enter" && found[at]) go(found[at].href);
              }}
            />
            <kbd className="kbd pointer-events-none absolute right-2.5">esc</kbd>
          </div>
          <ul className="mt-2 max-h-[58vh] space-y-0.5 overflow-y-auto">
            {found.map((f, i) => (
              <li key={f.href}>
                <Link
                  href={f.href}
                  onClick={() => { setOpen(false); setText(""); }}
                  className={`flex min-h-10 items-center justify-between gap-4 rounded-[7px] px-3 text-[14.5px] transition-colors ${
                    i === at ? "bg-accent-soft font-medium text-accent" : "text-text hover:bg-raise"
                  }`}
                >
                  <span className="truncate">{f.label}</span>
                  <span className="chip flex-none !py-px !text-[12px]">{f.section}</span>
                </Link>
              </li>
            ))}
            {!found.length && <li className="px-3 py-4 text-center text-[14.5px] text-dim">Nothing matches. Try a shorter word.</li>}
          </ul>
          <div className="mt-2 hidden items-center justify-between border-t border-line-soft px-2 pt-2 text-[12.5px] text-mute sm:flex">
            <span className="flex items-center gap-1.5"><kbd className="kbd">↑↓</kbd> navigate</span>
            <span className="flex items-center gap-1.5"><kbd className="kbd">↵</kbd> open</span>
          </div>
        </div>
      )}
    </div>
  );
}

function AccountPanel({ user, signOutAction, close }: { user: User; signOutAction: () => Promise<void>; close: () => void }) {
  const [log, setLog] = useState(false);
  const item = "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[14.5px] text-dim transition-colors hover:bg-raise hover:text-text";
  return (
    <>
      <div className="border-b border-line px-2.5 pb-3 pt-1">
        <div className="truncate text-[15px] font-semibold text-text">{user.name || "Your account"}</div>
        <div className="truncate text-[13.5px] text-mute">{user.email}</div>
      </div>
      <div className="space-y-0.5 border-b border-line py-2">
        {SETTINGS.tabs.map((t) => <Link key={t.href} href={t.href} onClick={close} className={item}><Icon name={t.label === "Gates" ? "gates" : "settings"} size={16} className="text-mute" />{t.label}</Link>)}
        <button type="button" className={item} aria-expanded={log} onClick={() => setLog(!log)}><Icon name="log" size={16} className="text-mute" />Activity this session</button>
        {log && <div className="px-1 pt-1"><ActivityLog /></div>}
      </div>
      <div className="border-b border-line px-1 py-3"><ThemeSwitch /></div>
      <form action={signOutAction} className="pt-2">
        <button type="submit" className={item}><Icon name="signout" size={16} className="text-mute" />Sign out</button>
      </form>
    </>
  );
}

export function TopBar({ user, signOutAction, admin, agent }: { user: User; signOutAction: () => Promise<void>; admin: boolean; agent: boolean }) {
  const path = usePathname();
  const here = locate(path)?.section.label;
  const [menu, setMenu] = useState<"account" | "more" | null>(null);
  const { unseen, seen } = useOutput();
  const close = () => setMenu(null);
  const account = useDismiss(menu === "account", close);
  const more = useDismiss(menu === "more", close);
  useEffect(() => setMenu(null), [path]);
  useEffect(() => { if (menu === "account") seen(); }, [menu, seen]);
  const initials = (user.name || user.email || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const phone = SECTIONS.slice(0, 4);
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[6px] focus:bg-panel focus:px-4 focus:py-2 focus:shadow-lg">Skip to the page</a>
      <header className="sticky top-0 z-30 border-b border-line bg-panel/95 backdrop-blur-md">
        <div className="flex h-14 items-center gap-4 px-4 md:gap-6 md:px-6">
          <Link href="/app" className="inline-flex flex-none items-center gap-2.5 text-[17px] font-bold tracking-[-0.02em] text-text transition-opacity hover:opacity-85">
            <Mark size={26} />
            <span>Trading Labs</span>
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
            {SECTIONS.map((s) => {
              const on = s.label === here;
              return (
                <Link
                  key={s.label}
                  href={s.tabs[0].href}
                  aria-current={on ? (path === s.tabs[0].href ? "page" : "true") : undefined}
                  className={`relative flex h-14 items-center px-3 text-[15px] transition-colors lg:px-3.5 ${
                    on ? "font-semibold text-text" : "font-medium text-dim hover:text-text"
                  }`}
                >
                  <span className={`rounded-[6px] px-2 py-1 transition-colors ${on ? "bg-raise/70" : "hover:bg-raise/60"}`}>{s.label}</span>
                  {on && <span aria-hidden className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-t-full bg-accent" />}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-2 md:gap-2.5">
            <Search admin={admin} />
            {agent && <AgentButton />}
            <div ref={account} className="relative">
              <button
                type="button"
                aria-label="Account and settings"
                aria-expanded={menu === "account"}
                onClick={() => setMenu(menu === "account" ? null : "account")}
                className={`relative grid size-9 cursor-pointer place-items-center rounded-full border text-[13.5px] font-bold transition-[background-color,border-color,transform] active:scale-95 ${
                  menu === "account" ? "border-accent bg-accent-soft text-accent" : "border-line-strong bg-raise text-text hover:border-mute"
                }`}
              >
                {initials}
                {unseen > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-panel bg-second" />}
              </button>
              {menu === "account" && (
                <div
                  className="pop-in absolute right-0 top-11 z-50 max-h-[calc(100vh-5rem)] w-72 overflow-y-auto rounded-[10px] border border-line-strong bg-panel p-2.5"
                  style={{ boxShadow: "var(--shadow-pop)" }}
                >
                  <AccountPanel user={user} signOutAction={signOutAction} close={close} />
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* phones: the four sections used most sit under the thumb, the rest behind More */}
      <div ref={more} className="md:hidden">
        {menu === "more" && (
          <nav aria-label="All pages" className="fixed inset-x-0 bottom-[62px] top-14 z-30 overflow-y-auto border-t border-line bg-panel px-4 pb-6 pt-4">
            {[...SECTIONS, SETTINGS].map((s) => (
              <section key={s.label} className="mb-5">
                <h2 className="mb-1.5 text-[13px] font-semibold tracking-[0.02em] text-mute">{s.label}</h2>
                <ul className="divide-y divide-line-soft rounded-[8px] border border-line bg-desk/50">
                  {s.tabs.filter((t) => !t.admin || admin).map((t) => (
                    <li key={t.href}>
                      <Link
                        href={t.href}
                        onClick={close}
                        aria-current={path === t.href ? "page" : undefined}
                        className={`flex min-h-11 items-center justify-between px-3.5 text-[15px] ${path === t.href ? "bg-accent-soft font-semibold text-accent" : "text-text"}`}
                      >
                        {t.label}
                        <Icon name="arrowRight" size={14} className="text-mute" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </nav>
        )}
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 grid h-[62px] grid-cols-5 border-t border-line bg-panel/95 backdrop-blur-md">
          {phone.map((s) => {
            const on = s.label === here && menu !== "more";
            return (
              <Link
                key={s.label}
                href={s.tabs[0].href}
                aria-current={on ? "true" : undefined}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[12.5px] transition-colors ${on ? "font-semibold text-accent" : "text-dim"}`}
              >
                {on && <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 rounded-b-full bg-accent" />}
                <Icon name={s.icon} size={19} />{s.label}
              </Link>
            );
          })}
          <button
            type="button"
            aria-expanded={menu === "more"}
            onClick={() => setMenu(menu === "more" ? null : "more")}
            className={`relative flex cursor-pointer flex-col items-center justify-center gap-0.5 text-[12.5px] transition-colors ${menu === "more" ? "font-semibold text-accent" : "text-dim"}`}
          >
            {menu === "more" && <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 rounded-b-full bg-accent" />}
            <Icon name="log" size={19} />More
          </button>
        </nav>
      </div>
    </>
  );
}
