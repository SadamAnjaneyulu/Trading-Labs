import { requireUserId } from "@/auth";
import { listRuleSets, listTradeSources } from "@/lib/data";
import { listExamSources } from "@/lib/examSources";
import { FirmAccounts } from "@/components/FirmAccounts";
import { FundedClient } from "@/components/FundedClient";
import { PropSimTabs } from "@/components/PropSimTabs";
import { PageHeader } from "@/components/ui";
import { ruleValues, ruleWatch } from "@/lib/propFirms/watch";

export const metadata = { title: "Prop sim" };

export default async function Funded() {
  const [sources, exams, ruleSets, watch, values] = await Promise.all([
    listTradeSources(), requireUserId().then(listExamSources), listRuleSets(), ruleWatch().catch(() => []), ruleValues().catch(() => []),
  ]);
  return (
    <>
      <PageHeader title="Prop sim">
        Pick a prop firm account and your strategies to see the chance of passing, and which of them to trade from where the account stands.
      </PageHeader>
      <PropSimTabs
        firm={<FirmAccounts sources={sources} exams={exams} watch={watch} values={values} />}
        own={<FundedClient sources={sources} ruleSets={ruleSets.map((r) => ({ id: r.id, name: r.name, rules: r.rules }))} />}
      />
    </>
  );
}
