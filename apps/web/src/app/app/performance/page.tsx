import { PerformanceCharts } from "@/components/ResearchCharts";
import { PageHeader } from "@/components/ui";
import { listDeskSources } from "@/lib/data";

export const metadata = { title: "Performance" };

export default async function Performance() {
  return (
    <>
      <PageHeader title="Performance">Profit, drawdown and daily risk of a saved trade list, after the costs you add.</PageHeader>
      <PerformanceCharts sources={await listDeskSources()} />
    </>
  );
}
