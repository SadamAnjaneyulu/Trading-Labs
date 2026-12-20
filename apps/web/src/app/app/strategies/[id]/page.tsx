import { notFound } from "next/navigation";
import { getGates, getStrategy } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { StrategyForm } from "@/components/StrategyForm";
import { Ledger } from "@/components/Ledger";
import { GateBadge, PageHeader } from "@/components/ui";
import { BacktestRulesButton } from "@/components/BacktestRulesButton";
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
  const [s, gates, session] = await Promise.all([getStrategy(id), getGates(), auth()]);
  if (!s) notFound();
  const dock = agentReady() && isAdminEmail(session?.user?.email);
  return (
    <>
      <PageHeader section="Research / Strategies" title={s.name}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <GateBadge v={evaluateGates(s.validation, gates)} />
          {dock && (
            <BacktestRulesButton s={{ name: s.name, market: s.market, instrument: s.instrument, timeframe: s.timeframe, hypothesis: s.hypothesis, rules: s.rules }} />
          )}
          <span className="hint">
            {s.hasTrades
              ? "A trade list is stored, so the evaluation simulator and cost stress can use it."
              : "No trade list stored yet. Save one from Metrics lab to use the evaluation simulator and cost stress."}
          </span>
        </span>
      </PageHeader>
      <div className="space-y-5">
        <StrategyForm
          created={created}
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
