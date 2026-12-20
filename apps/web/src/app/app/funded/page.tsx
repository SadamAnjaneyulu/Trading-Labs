import { listRuleSets, listTradeSources } from "@/lib/data";
import { FundedClient } from "@/components/FundedClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Evaluation simulator" };

export default async function Funded() {
  const [sources, ruleSets] = await Promise.all([listTradeSources(), listRuleSets()]);
  return (
    <>
      <PageHeader section="Prop firms" title="Evaluation simulator">
        Run your trade lists through the prop firm rules you enter: how often the evaluation passes, what each funded account costs,
        how many trading days the next one takes and what the funded account is likely to pay out.
      </PageHeader>
      <FundedClient sources={sources} ruleSets={ruleSets.map((r) => ({ id: r.id, name: r.name, rules: r.rules }))} />
    </>
  );
}
