import { getGates, listStrategies } from "@/lib/data";
import { LabClient } from "@/components/LabClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Performance" };

export default async function Lab() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  return (
    <>
      <PageHeader section="Validate" title="Performance">
        Paste a trade list to get the seven desk metrics, the selection bias checks and the fragility checks, then save them to a
        strategy. Backtest and forward histories are stored separately for the Prop desk.
      </PageHeader>
      <LabClient strategies={rows.map((r) => ({ id: r.id, name: r.name, market: r.market }))} dsrGate={gates.dsr ?? null} top5Gate={gates.top5 ?? null} />
    </>
  );
}
