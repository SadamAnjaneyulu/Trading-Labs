import { TabRow } from "./SectionTabs";

export function StrategyTabs({ id, current }: { id: string; current: "strategy" | "paper" }) {
  const base = `/app/strategies/${id}`;
  return <TabRow label="This strategy" current={current === "paper" ? `${base}/paper` : base} tabs={[{ href: base, label: "Strategy" }, { href: `${base}/paper`, label: "Paper trading" }]} />;
}
