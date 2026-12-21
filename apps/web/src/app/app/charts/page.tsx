import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { listDeskSources } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { ResearchCharts } from "@/components/ResearchCharts";

export const metadata = { title: "Research charts" };
export default async function Charts({searchParams}:{searchParams:Promise<{kind?:string;history?:string}>}) {
  const {kind,history}=await searchParams;
  const admin=isAdminEmail((await auth())?.user?.email);
  const agent = agentReady() && admin;
  return <>
    <PageHeader section="Research" title="Research charts">
      Review a backtest, follow a market feed or replay a recorded session.
    </PageHeader>
    <ResearchCharts key={kind+"-"+history} initialKind={kind} history={history==="1"} admin={admin} agent={agent} sources={await listDeskSources()} />
  </>;
}
