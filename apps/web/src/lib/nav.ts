/** The menu: six sections, each with its pages as tabs, and Settings under the account. Pure. */
import type { IconName } from "@/components/Icon";

/** `find` holds the other words someone may type in the search box for this page. */
export type Tab = { href: string; label: string; admin?: boolean; find?: string };
export type Section = { label: string; icon: IconName; tabs: Tab[] };

export const SECTIONS: Section[] = [
  { label: "Desk", icon: "status", tabs: [{ href: "/app", label: "Overview", find: "home dashboard counts" }] },
  {
    label: "Markets", icon: "prop",
    tabs: [
      { href: "/app/markets", label: "Day view", find: "live chart range bound trending today next day tomorrow forecast levels range probability drawing tools" },
      { href: "/app/markets/chain", label: "Option chain", find: "greeks delta heston fair curve mispricing model price strikes" },
      { href: "/app/markets/volatility", label: "Volatility surface", find: "iv smile skew implied 3d" },
      { href: "/app/markets/positioning", label: "Positioning", find: "open interest call writing put writing gamma exposure gex levels walls short covering" },
      { href: "/app/markets/similar", label: "Similar days", find: "what happened next gap up gap down probability history pattern chance if then" },
      { href: "/app/markets/garch", label: "GARCH", find: "volatility forecast calm high value at risk position size 3d" },
      { href: "/app/markets/montecarlo", label: "Monte Carlo", find: "simulation simulated paths probability chance forecast 3d" },
      { href: "/app/markets/book", label: "Order book", find: "depth imbalance level 2 l2 crypto" },
      { href: "/app/markets/past", label: "Past days", find: "regime history recorded replay iv book" },
    ],
  },
  {
    label: "Research", icon: "lab",
    tabs: [
      { href: "/app/assistant", label: "Agent", find: "chat ask ai" },
      { href: "/app/strategies/new", label: "New test", find: "idea backtest form" },
      { href: "/app/runs", label: "Runs", find: "backtests results history" },
      { href: "/app/seen", label: "Seen days", find: "final exam held back out of sample unseen lock split" },
      { href: "/app/validate", label: "Robustness", find: "overfitting pbo walk forward deflated sharpe reality check" },
      { href: "/app/performance", label: "Performance", find: "drawdown var rolling sharpe monthly returns" },
      { href: "/app/factors", label: "Factors", find: "factor returns ic" },
      { href: "/app/lab", label: "Import trades", find: "paste trade list metrics" },
    ],
  },
  {
    label: "Strategies", icon: "strategies",
    tabs: [
      { href: "/app/strategies", label: "All strategies", find: "registry" },
      { href: "/app/pipeline", label: "Pipeline", find: "stages" },
      { href: "/app/paper", label: "Paper trading", find: "forward" },
      { href: "/app/live", label: "Live", find: "running run stop algo ninjatrader topstepx quantower metatrader mt5 futures platform" },
    ],
  },
  {
    label: "Portfolio", icon: "brokers",
    tabs: [
      { href: "/app/portfolio", label: "Portfolio", find: "account balance funds profit loss p&l orders positions holdings" },
      { href: "/app/brokers", label: "Brokers", find: "zerodha upstox dhan groww icici connect login api key futures platform integration ninjatrader topstepx quantower metatrader mt5" },
      { href: "/app/prop", label: "Prop desk", find: "allocation capital" },
      { href: "/app/funded", label: "Prop sim", find: "funded evaluation firm" },
    ],
  },
  {
    label: "Data", icon: "data",
    tabs: [
      { href: "/app/data", label: "Stored data", find: "coverage import bars csv" },
      { href: "/app/groww", label: "Groww live", admin: true, find: "record" },
    ],
  },
];

export const SETTINGS: Section = {
  label: "Settings", icon: "settings",
  tabs: [{ href: "/app/settings", label: "Settings", find: "account backup api keys" }, { href: "/app/gates", label: "Gates", find: "pass marks" }],
};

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

/** Pages whose section, name or other words hold every word typed. */
export function findPages(text: string, admin: boolean): { href: string; label: string; section: string }[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return [...SECTIONS, SETTINGS].flatMap((s) => s.tabs.filter((t) => !t.admin || admin).filter((t) => {
    const all = `${s.label} ${t.label} ${t.find ?? ""}`.toLowerCase();
    return words.every((w) => all.includes(w));
  }).map((t) => ({ href: t.href, label: t.label, section: s.label })));
}
