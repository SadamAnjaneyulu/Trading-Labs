import { listDeskSources } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { ResearchCharts } from "@/components/ResearchCharts";

export const metadata = { title: "Research charts" };
export default async function Charts() {
  return <>
    <PageHeader section="Research" title="Research charts">
      Inspect a strategy, market or snapshot. Each view explains how to read the numbers and what the evidence can support.
    </PageHeader>
    <ResearchCharts sources={await listDeskSources()} />
  </>;
}
