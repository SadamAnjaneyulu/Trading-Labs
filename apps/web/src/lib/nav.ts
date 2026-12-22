/** The menu: six sections, each with its pages as tabs, and Settings under the account. Pure. */
import type { IconName } from "@/components/Icon";

export type Tab = { href: string; label: string; admin?: boolean };
export type Section = { label: string; icon: IconName; tabs: Tab[] };

export const SECTIONS: Section[] = [
  {
    label: "Desk", icon: "status",
    tabs: [
      { href: "/app", label: "Overview" },
      { href: "/app/strategies", label: "Strategies" },
      { href: "/app/pipeline", label: "Pipeline" },
      { href: "/app/live", label: "Live" },
      { href: "/app/paper", label: "Paper trading" },
    ],
  },
  {
    label: "Test", icon: "lab",
    tabs: [
      { href: "/app/strategies/new", label: "New idea" },
      { href: "/app/assistant", label: "Agent" },
      { href: "/app/lab", label: "Import trades" },
      { href: "/app/validate", label: "Robustness" },
      { href: "/app/charts", label: "Research charts" },
    ],
  },
  { label: "Brokers", icon: "brokers", tabs: [{ href: "/app/brokers", label: "Brokers" }] },
  { label: "Runs", icon: "pipeline", tabs: [{ href: "/app/runs", label: "Runs" }] },
  { label: "Prop", icon: "prop", tabs: [{ href: "/app/prop", label: "Prop desk" }, { href: "/app/funded", label: "Prop sim" }] },
  {
    label: "Data", icon: "data",
    tabs: [{ href: "/app/data", label: "Stored" }, { href: "/app/crypto", label: "Order book" }, { href: "/app/groww", label: "Groww live", admin: true }],
  },
];

export const SETTINGS: Section = { label: "Settings", icon: "settings", tabs: [{ href: "/app/settings", label: "Account" }, { href: "/app/gates", label: "Gates" }] };

/** The section and tab an address belongs to. The longest matching tab wins, so /app/strategies/new is not a strategy. */
export function locate(path: string): { section: Section; tab: Tab } | null {
  let best: { section: Section; tab: Tab } | null = null;
  for (const section of [...SECTIONS, SETTINGS]) {
    for (const tab of section.tabs) {
      const hit = path === tab.href || (tab.href !== "/app" && path.startsWith(`${tab.href}/`));
      if (hit && (!best || tab.href.length > best.tab.href.length)) best = { section, tab };
    }
  }
  return best;
}
