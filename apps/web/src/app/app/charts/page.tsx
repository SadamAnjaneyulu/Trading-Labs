import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { listDeskSources } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { ResearchCharts } from "@/components/ResearchCharts";

export const metadata = { title: "Research charts" };
export default async function Charts() {
  const agent = agentReady() && isAdminEmail((await auth())?.user?.email);
  return <>
    <PageHeader section="Research" title="Research charts">
      Review a backtest, follow a market feed or replay a recorded session.
    </PageHeader>
    <ResearchCharts agent={agent} sources={await listDeskSources()} />
  </>;
}
