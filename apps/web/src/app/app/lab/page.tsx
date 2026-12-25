import { getGates, listStrategies } from "@/lib/data";
import { LabClient } from "@/components/LabClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Import trades" };

export default async function Lab() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  return (
    <>
      <PageHeader title="Import trades" />
      <LabClient strategies={rows.map((r) => ({ id: r.id, name: r.name, market: r.market }))} dsrGate={gates.dsr ?? null} top5Gate={gates.top5 ?? null} />
    </>
  );
}
