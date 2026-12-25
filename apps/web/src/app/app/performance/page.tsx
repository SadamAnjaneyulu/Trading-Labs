import { PerformanceCharts } from "@/components/ResearchCharts";
import { PageHeader } from "@/components/ui";
import { listDeskSources } from "@/lib/data";

export const metadata = { title: "Performance" };

export default async function Performance() {
  return (
    <>
      <PageHeader title="Performance" />
      <PerformanceCharts sources={await listDeskSources()} />
    </>
  );
}
