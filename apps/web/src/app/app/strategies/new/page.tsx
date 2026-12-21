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
      <PageHeader section="Research / Strategies" title="New strategy">
        {agent === "ready"
          ? "Describe what you want to backtest in plain language. Use Save as strategy on your message when you want to keep the idea."
          : "Record your hypothesis, trading rules and what result would disprove the idea."}
      </PageHeader>
      <NewStrategyClient agent={agent} />
    </>
  );
}
