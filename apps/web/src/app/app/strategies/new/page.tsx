import { auth } from "@/auth";
import { NewStrategyClient } from "@/components/NewStrategyClient";
import { PageHeader } from "@/components/ui";
import { agentReady, isAdminEmail } from "@/lib/admin";

export const metadata = { title: "New strategy" };

export default async function NewStrategy() {
  const session = await auth();
  const agent = isAdminEmail(session?.user?.email) ? (agentReady() ? "ready" : "unconfigured") : "restricted";
  return (
    <>
      <PageHeader title="New test" />
      <NewStrategyClient agent={agent} />
    </>
  );
}
