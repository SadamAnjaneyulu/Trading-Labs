"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { locate } from "@/lib/nav";

/** A row of links. On a phone it scrolls sideways in one line, so the tabs never stack into a block. */
export function TabRow({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto p-1 py-2 [scrollbar-width:none]">
      {tabs.map((t) => {
        const on = t.href === current;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={`inline-flex h-8 flex-none items-center whitespace-nowrap rounded-[var(--r-ctl)] px-3 text-body transition-colors ${on ? "bg-panel font-semibold text-accent shadow-[0_0_0_1px_var(--color-line)]" : "font-medium text-dim hover:bg-raise hover:text-text"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** The section's tabs over the page. Markets draws its own frame: an instrument list beside the tabs. */
export function PageFrame({ admin, children }: { admin: boolean; children: React.ReactNode }) {
  const here = locate(usePathname());
  if (here?.section.label === "Markets") return <main id="main" className="pb-24 md:pb-0">{children}</main>;
  const tabs = here?.section.tabs.filter((t) => !t.admin || admin) ?? [];
  return (
    <>
      {here && tabs.length > 1 && (
        <div className="px-2 md:px-4"><TabRow label={`${here.section.label} pages`} tabs={tabs} current={here.tab.href} /></div>
      )}
      <main id="main" className="mx-auto max-w-[1400px] px-4 pb-28 pt-6 md:px-6 md:pb-16 md:pt-8">{children}</main>
    </>
  );
}
