import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { listDeskSources } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { ResearchCharts } from "@/components/ResearchCharts";

export const metadata = { title: "Live market" };
export default async function Charts({searchParams}:{searchParams:Promise<{kind?:string;history?:string}>}) {
  const {kind,history}=await searchParams;
  const admin=isAdminEmail((await auth())?.user?.email);
  const agent = agentReady() && admin;
  return <>
    <PageHeader title="Live market">
      Live option chains with the model checks, plus backtest charts and recorded sessions.
    </PageHeader>
    <ResearchCharts key={kind+"-"+history} initialKind={kind} history={history==="1"} admin={admin} agent={agent} sources={await listDeskSources()} />
  </>;
}
