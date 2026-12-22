import { notFound } from "next/navigation";
import Link from "next/link";
import { getGates, getStrategy, getStrategyRun } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { StrategyForm } from "@/components/StrategyForm";
import { StrategyTabs } from "@/components/StrategyTabs";
import { Ledger } from "@/components/Ledger";
import { GateBadge, PageHeader } from "@/components/ui";
import type { MARKETS, StageId } from "@/lib/constants";
import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const s = await getStrategy((await params).id);
  return { title: s?.name ?? "Strategy" };
}

export default async function StrategyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const { id } = await params;
  const created = (await searchParams).created === "1";
  const [s, gates, session, tested] = await Promise.all([getStrategy(id), getGates(), auth(), getStrategyRun(id)]);
  if (!s) notFound();
  const dock = agentReady() && isAdminEmail(session?.user?.email);
  return (
    <>
      <PageHeader title={s.name} actions={tested && <Link href={`/app/runs/${tested.id}/edit`} className="btn-primary">Change its rules and test</Link>}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <GateBadge v={evaluateGates(s.validation, gates)} />
          <span className="hint">
            {s.hasTrades
              ? "A trade list is stored, so the evaluation simulator and cost stress can use it."
              : "No trade list stored yet. Save one in Import trades to use the prop sim and cost stress."}
          </span>
        </span>
      </PageHeader>
      <StrategyTabs id={s.id} current="strategy" />
      <div className="space-y-5">
        <StrategyForm
          created={created}
          agent={dock}
          init={{
            id: s.id,
            name: s.name,
            market: s.market as (typeof MARKETS)[number],
            stage: s.stage as StageId,
            instrument: s.instrument,
            timeframe: s.timeframe,
            account: s.account,
            hypothesis: s.hypothesis,
            mechanism: s.mechanism,
            rules: s.rules,
            falsify: s.falsify,
            notes: s.notes,
            backtest: s.backtest,
            forward: s.forward,
            validation: s.validation,
          }}
        />
        <Ledger strategyId={s.id} entries={s.ledger} />
      </div>
    </>
  );
}
