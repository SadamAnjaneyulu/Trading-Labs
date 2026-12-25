import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";
import { agentReady } from "@/lib/admin";

export const metadata = { title: "Agent" };

export default function AssistantPage() {
  const ready = agentReady();
  return (
    <>
      <PageHeader title="Agent" />
      <AssistantClient ready={ready} />
    </>
  );
}
