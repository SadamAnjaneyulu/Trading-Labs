"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { findPages, locate, SECTIONS, SETTINGS } from "@/lib/nav";
import { readTheme, saveTheme, THEMES, type Theme } from "@/lib/theme";
import { findInstruments } from "@/lib/markets";
import { useShareSearch } from "./StockSearch";
import { AgentButton } from "./AgentDock";
import { Logo } from "./Brand";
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
      <legend className="mb-1.5 text-label text-mute">Theme</legend>
      <div className="grid gap-0.5">
        {THEMES.map(([value, label]) => (
          <label key={value} className={`flex min-h-9 cursor-pointer items-center gap-2.5 rounded-[var(--r-ctl)] px-2 text-body ${theme === value ? "bg-accent-soft font-medium" : "hover:bg-raise"}`}>
            <input type="radio" name="theme" value={value} checked={theme === value} className="accent-accent" onChange={() => { setTheme(value); saveTheme(value); }} />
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
      <button type="button" onClick={() => setOpen(true)} className="hidden h-[34px] w-[17rem] cursor-text items-center gap-2 whitespace-nowrap rounded-[var(--r-ctl)] border border-line bg-desk px-3 text-left text-label text-mute transition-colors hover:border-line-strong lg:flex">
        <Icon name="search" size={16} /><span className="grow">Find a page or instrument</span><kbd className="num rounded-[4px] border border-line bg-panel px-1.5 text-caption text-mute">Ctrl K</kbd>
      </button>
      {open && (
        <div role="dialog" aria-label="Find a page or instrument" className="fixed inset-x-3 top-2 z-50 rounded-[var(--r-pane)] border border-line bg-panel p-2 shadow-pop sm:absolute sm:inset-x-auto sm:right-0 sm:top-0 sm:w-[26rem]">
          <input
            ref={input} className="input" placeholder="Try: greeks, smile, Bank Nifty" aria-label="Find a page or instrument" value={text}
            onChange={(e) => { setText(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => Math.max(0, Math.min(found.length - 1, n + (e.key === "ArrowDown" ? 1 : -1)))); }
              if (e.key === "Enter" && found[at]) go(found[at].href);
            }}
          />
          <ul className="mt-2 max-h-[60vh] overflow-y-auto">
            {found.map((f, i) => (
              <li key={f.href}>
                <Link href={f.href} onClick={() => { setOpen(false); setText(""); }} className={`flex min-h-10 items-center justify-between gap-4 rounded-[var(--r-ctl)] px-3 text-body ${i === at ? "bg-raise" : "hover:bg-raise"}`}>
                  {f.label}<span className="text-label text-mute">{f.section}</span>
                </Link>
              </li>
            ))}
            {!found.length && <li className="px-3 py-3 text-body text-dim">Nothing matches. Try a shorter word.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

function AccountPanel({ user, signOutAction, close }: { user: User; signOutAction: () => Promise<void>; close: () => void }) {
  const [log, setLog] = useState(false);
  const item = "flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[var(--r-ctl)] px-2 text-left text-body hover:bg-raise";
  return (
    <>
      <div className="border-b border-line px-2 pb-3">
        <div className="truncate font-semibold">{user.name || "Your account"}</div>
        <div className="truncate text-label text-mute">{user.email}</div>
      </div>
      <div className="border-b border-line px-0 py-2">
        {SETTINGS.tabs.map((t) => <Link key={t.href} href={t.href} onClick={close} className={item}><Icon name={t.label === "Gates" ? "gates" : "settings"} className="text-mute" />{t.label}</Link>)}
        <button type="button" className={item} aria-expanded={log} onClick={() => setLog(!log)}><Icon name="log" className="text-mute" />Activity this session</button>
        {log && <ActivityLog />}
      </div>
      <div className="border-b border-line px-2 py-3"><ThemeSwitch /></div>
      <form action={signOutAction} className="pt-2">
        <button type="submit" className={item}><Icon name="signout" className="text-mute" />Sign out</button>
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
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--r-ctl)] focus:bg-panel focus:px-4 focus:py-2">Skip to the page</a>
      <header className="sticky top-0 z-30 border-b border-line bg-panel">
        <div className="flex h-14 items-center gap-4 px-4 md:gap-6 md:px-5">
          <Link href="/app" className="inline-flex flex-none items-center"><Logo height={20} /></Link>
          <nav aria-label="Main" className="hidden h-full md:flex">
            {SECTIONS.map((s) => {
              const on = s.label === here;
              return (
                <Link key={s.label} href={s.tabs[0].href} aria-current={on ? (path === s.tabs[0].href ? "page" : "true") : undefined}
                  className={`flex h-full items-center border-b-[2.5px] px-2.5 text-body transition-colors lg:px-3.5 ${on ? "border-accent bg-[linear-gradient(var(--color-accent-soft),var(--color-accent-soft))] bg-[length:100%_34px] bg-center bg-no-repeat font-semibold text-accent" : "border-transparent font-medium text-dim hover:text-text"}`}>
                  {s.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1.5 md:gap-2.5">
            <Search admin={admin} />
            {agent && <AgentButton />}
            <div ref={account} className="relative">
              <button type="button" aria-label="Account and settings" aria-expanded={menu === "account"} onClick={() => setMenu(menu === "account" ? null : "account")}
                className="relative grid size-[38px] cursor-pointer place-items-center rounded-full border border-line bg-raise text-label font-semibold hover:border-line-strong">
                {initials}
                {unseen > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-panel bg-second" />}
              </button>
              {menu === "account" && (
                <div className="absolute right-0 top-11 z-50 max-h-[calc(100vh-5rem)] w-72 overflow-y-auto rounded-[var(--r-pane)] border border-line bg-panel p-3 shadow-pop">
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
          <nav aria-label="All pages" className="fixed inset-x-0 bottom-[calc(60px+env(safe-area-inset-bottom))] top-14 z-30 overflow-y-auto border-t border-line bg-panel px-4 pb-6 pt-4">
            {[...SECTIONS, SETTINGS].map((s) => (
              <section key={s.label} className="mb-5">
                <h2 className="mb-1 text-label font-semibold text-mute">{s.label}</h2>
                <ul>{s.tabs.filter((t) => !t.admin || admin).map((t) => (
                  <li key={t.href} className="border-b border-line-soft"><Link href={t.href} onClick={close} aria-current={path === t.href ? "page" : undefined} className="flex min-h-11 items-center text-lead">{t.label}</Link></li>
                ))}</ul>
              </section>
            ))}
          </nav>
        )}
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 grid h-[calc(60px+env(safe-area-inset-bottom))] grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)]">
          {phone.map((s) => {
            const on = s.label === here && menu !== "more";
            return (
              <Link key={s.label} href={s.tabs[0].href} aria-current={on ? "true" : undefined} className={`flex flex-col items-center justify-center gap-0.5 text-caption ${on ? "font-semibold text-accent shadow-[inset_0_2px_0_var(--color-accent)]" : "text-dim"}`}>
                <Icon name={s.icon} size={20} />{s.label}
              </Link>
            );
          })}
          <button type="button" aria-expanded={menu === "more"} onClick={() => setMenu(menu === "more" ? null : "more")}
            className={`flex cursor-pointer flex-col items-center justify-center gap-0.5 text-caption ${menu === "more" ? "font-semibold text-accent shadow-[inset_0_2px_0_var(--color-accent)]" : "text-dim"}`}>
            <Icon name="log" size={20} />More
          </button>
        </nav>
      </div>
    </>
  );
}
