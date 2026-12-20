import { listRuleSets, listTradeSources } from "@/lib/data";
import { FundedClient } from "@/components/FundedClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Funded lab" };

export default async function Funded() {
  const [sources, ruleSets] = await Promise.all([listTradeSources(), listRuleSets()]);
  return (
    <>
      <PageHeader section="Prop firm" title="Funded lab">
        Run your trade lists through a prop evaluation you define: how often it passes, what each funded account costs, and how many
        trading days the next one takes.
      </PageHeader>
      <FundedClient sources={sources} ruleSets={ruleSets.map((r) => ({ id: r.id, name: r.name, rules: r.rules }))} />
    </>
  );
}
