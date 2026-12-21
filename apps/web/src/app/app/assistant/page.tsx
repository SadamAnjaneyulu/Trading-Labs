import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";
import { agentReady } from "@/lib/admin";

export const metadata = { title: "Agent" };

export default function AssistantPage() {
  const ready = agentReady();
  return (
    <>
      <PageHeader section="Research" title="Agent">
        Ask about financial markets, your market data, or a Trading Labs research task. The agent can run backtests and explain the
        results. Use Save as strategy to keep an idea for later.
      </PageHeader>
      <AssistantClient ready={ready} />
    </>
  );
}
