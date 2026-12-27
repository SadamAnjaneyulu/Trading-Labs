"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { locate } from "@/lib/nav";

/** A row of links. It wraps rather than scrolls, so no page is hidden off the edge on a phone. */
export function TabRow({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-1 border-b border-line">
      {tabs.map((t) => {
        const on = t.href === current;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={`relative -mb-px flex items-center px-3 py-2.5 text-[14.5px] transition-colors ${
              on ? "font-semibold text-accent" : "font-medium text-dim hover:text-text"
            }`}
          >
            <span className={`rounded-[6px] px-2 py-0.5 transition-colors ${on ? "bg-accent-soft" : "hover:bg-raise"}`}>{t.label}</span>
            {on && <span aria-hidden className="absolute inset-x-3 bottom-0 h-[2px] rounded-t-full bg-accent" />}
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
        <div className="bg-panel/80 px-2 md:px-4">
          <div className="mx-auto max-w-[1440px]">
            <TabRow label={`${here.section.label} pages`} tabs={tabs} current={here.tab.href} />
          </div>
        </div>
      )}
      <main id="main" className="mx-auto max-w-[1440px] px-4 pb-28 pt-6 md:px-6 md:pb-16 md:pt-7">{children}</main>
    </>
  );
}
