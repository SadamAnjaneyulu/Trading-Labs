import { notFound } from "next/navigation";
import { getGates, getStrategy } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { StrategyForm } from "@/components/StrategyForm";
import { Ledger } from "@/components/Ledger";
import { GateBadge, PageHeader } from "@/components/ui";
import type { MARKETS, StageId } from "@/lib/constants";

export default async function StrategyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [s, gates] = await Promise.all([getStrategy(id), getGates()]);
  if (!s) notFound();
  return (
    <>
      <PageHeader section="Research" title={s.name}>
        <span className="mr-3">
          <GateBadge v={evaluateGates(s.validation, gates)} />
        </span>
        <span className="hint">{s.hasTrades ? "Trade list stored, usable in Funded lab and cost stress." : "No trade list stored yet. Save one from Metrics lab."}</span>
      </PageHeader>
      <div className="space-y-5">
        <StrategyForm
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
