import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { listDeskSources } from "@/lib/data";

import { ResearchCharts } from "@/components/ResearchCharts";

export const metadata = { title: "Live market" };
export default async function Charts({searchParams}:{searchParams:Promise<{kind?:string;history?:string}>}) {
  const {kind,history}=await searchParams;
  const admin=isAdminEmail((await auth())?.user?.email);
  const agent = agentReady() && admin;
  return <>
    <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
      <h1 className="text-2xl font-semibold tracking-tight">Live market</h1>
      <span className="text-xs text-mute">Research only · No order routing</span>
    </header>
    <ResearchCharts key={kind+"-"+history} initialKind={kind} history={history==="1"} admin={admin} agent={agent} sources={await listDeskSources()} />
  </>;
}
