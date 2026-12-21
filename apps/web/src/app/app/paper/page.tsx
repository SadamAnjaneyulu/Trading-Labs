import { requireUserId } from "@/auth";
import { books } from "@/lib/paperStore";
import { listStrategies, getGates } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { PaperDesk } from "@/components/PaperDesk";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Paper trading" };
export default async function Paper() {
  const [initial, all, gates] = await Promise.all([books(await requireUserId()), listStrategies(), getGates()]);
  return <>
    <PageHeader section="Trade" title="Paper trading">
      Simulate one position per book against incoming bid and ask quotes. Signals and fills stay in Trading Labs. No orders go to a broker.
    </PageHeader>
    <PaperDesk initial={initial} strategies={all.map(s => ({ id: s.id, name: s.name, market: s.market, stage: s.stage, gates: evaluateGates(s.validation, gates) }))} />
  </>;
}
