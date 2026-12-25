import { FactorPanel } from "@/components/FactorPanel";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Factors" };

export default function FactorsPage() {
  return (
    <>
      <PageHeader title="Factors" />
      <FactorPanel />
    </>
  );
}
