"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { group: "Desk", items: [{ href: "/app", label: "Status" }, { href: "/app/live", label: "Live and paper" }] },
  { group: "Research", items: [{ href: "/app/pipeline", label: "Pipeline" }, { href: "/app/strategies", label: "Strategies" }, { href: "/app/assistant", label: "AI assistant" }] },
  {
    group: "Backtest",
    items: [
      { href: "/app/lab", label: "Metrics lab" },
      { href: "/app/validate", label: "Validation tools" },
      { href: "/app/gates", label: "Gates" },
    ],
  },
  { group: "Prop firm", items: [{ href: "/app/funded", label: "Funded lab" }] },
  { group: "Data", items: [{ href: "/app/data", label: "Market data" }] },
  { group: "Account", items: [{ href: "/app/settings", label: "Settings and backup" }] },
];

export function Sidebar({ user }: { user: string }) {
  const path = usePathname();
  const active = (href: string) => (href === "/app" ? path === "/app" : path === href || path.startsWith(href + "/"));
  return (
    <nav
      aria-label="Main"
      className="flex gap-1 overflow-x-auto border-b border-line bg-desk px-3 py-2 md:sticky md:top-0 md:h-screen md:w-56 md:flex-none md:flex-col md:gap-0 md:overflow-y-auto md:border-b-0 md:border-r md:px-3 md:py-5"
    >
      <Link href="/app" className="mb-6 hidden px-2 text-lg font-bold text-flame md:block">
        Trading Labs
      </Link>
      {NAV.map((g) => (
        <div key={g.group} className="flex gap-1 md:mb-5 md:flex-col md:gap-0.5">
          <span className="hidden px-2 pb-1.5 text-[12px] font-semibold text-mute md:block">{g.group}</span>
          {g.items.map((i) => (
            <Link
              key={i.href}
              href={i.href}
              aria-current={active(i.href) ? "page" : undefined}
              className={`whitespace-nowrap rounded-lg border px-3 py-2 text-[14px] ${
                active(i.href) ? "border-flame bg-panel text-text" : "border-transparent text-dim hover:bg-panel hover:text-text"
              }`}
            >
              {i.label}
            </Link>
          ))}
        </div>
      ))}
      <div className="mt-auto hidden truncate px-2 pt-4 text-[12px] text-mute md:block" title={user}>
        {user}
      </div>
    </nav>
  );
}
