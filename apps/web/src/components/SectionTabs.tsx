"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { locate } from "@/lib/nav";

/** A row of links. It wraps rather than scrolls, so no page is hidden off the edge on a phone. */
export function TabRow({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current: string }) {
  return (
    <nav aria-label={label} className="mb-6 flex flex-wrap gap-x-1 border-b border-line">
      {tabs.map((t) => {
        const on = t.href === current;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-[13.5px] transition-colors ${on ? "border-accent text-text" : "border-transparent text-dim hover:text-text"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function SectionTabs({ admin }: { admin: boolean }) {
  const here = locate(usePathname());
  if (!here) return null;
  const tabs = here.section.tabs.filter((t) => !t.admin || admin);
  return tabs.length < 2 ? null : <TabRow label={`${here.section.label} pages`} tabs={tabs} current={here.tab.href} />;
}
