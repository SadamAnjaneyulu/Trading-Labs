import { notFound } from "next/navigation";
import { requireUserId } from "@/auth";
import { books } from "@/lib/paperStore";
import { getGates, getStrategy } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { PaperDesk } from "@/components/PaperDesk";
import { StrategyTabs } from "@/components/StrategyTabs";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Paper trading" };

export default async function StrategyPaper({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [s, gates, userId] = await Promise.all([getStrategy(id), getGates(), requireUserId()]);
  if (!s) notFound();
  const all = await books(userId);
  return (
    <>
      <PageHeader title={s.name}>Simulate one position per book against incoming bid and ask quotes. No orders go to a broker.</PageHeader>
      <StrategyTabs id={s.id} current="paper" />
      <PaperDesk only={s.id} initial={all.filter((b) => b.strategyId === s.id)} strategies={[{ id: s.id, name: s.name, market: s.market, stage: s.stage, gates: evaluateGates(s.validation, gates) }]} />
    </>
  );
}
