import { FactorPanel } from "@/components/FactorPanel";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Factors" };

export default function FactorsPage() {
  return (
    <>
      <PageHeader title="Factors">Rank stocks by a score and see whether the higher ones went on to do better.</PageHeader>
      <FactorPanel />
    </>
  );
}
