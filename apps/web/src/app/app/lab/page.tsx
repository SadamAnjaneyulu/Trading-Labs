import { getGates, listStrategies } from "@/lib/data";
import { LabClient } from "@/components/LabClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Metrics lab" };

export default async function Lab() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  return (
    <>
      <PageHeader section="Validation" title="Metrics lab">
        Paste a trade list to get the seven desk metrics, the selection bias checks and the fragility checks, then save them to a
        strategy. Saving as a backtest also stores the trade list for the evaluation simulator and cost stress.
      </PageHeader>
      <LabClient strategies={rows.map((r) => ({ id: r.id, name: r.name }))} dsrGate={gates.dsr ?? null} top5Gate={gates.top5 ?? null} />
    </>
  );
}
