import Link from "next/link";
import { evaluateGates } from "@/lib/gates";
import { getGates, listDeskSources, listRuleSets } from "@/lib/data";
import { PropDesk } from "@/components/PropDesk";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Prop desk" };

export default async function PropPage() {
  const [sources, rules, gates] = await Promise.all([listDeskSources(), listRuleSets(), getGates()]);
  return (
    <>
      <PageHeader section="Prop" title="Prop desk" actions={<Link className="btn" href="/app/lab">Import trades</Link>}>
        Check drawdowns against your backtest, size a portfolio and test it under your firm’s rules. This desk reads saved trades and never sends orders.
      </PageHeader>
      {sources.length ? (
        <PropDesk gates={Object.fromEntries(sources.map(s => [s.id, evaluateGates((s.validation ?? {}) as import("@/lib/constants").Validation, gates)]))} sources={sources.map(({ validation, ...s }) => s)} ruleSets={rules.map(({ id, name, rules }) => ({ id, name, rules }))} />
      ) : (
        <div className="panel">
          <Empty title="Start with a strategy and its backtest" action={<Link href="/app/strategies" className="btn">Open strategies</Link>}>
            Save a strategy, then use Performance to import closed trades as date and net P&amp;L.
            Use at least 100 trades before your replay date, or add a separate paper or live export to monitor forward results.
          </Empty>
        </div>
      )}
    </>
  );
}
