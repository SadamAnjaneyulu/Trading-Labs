import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";
import { agentReady } from "@/lib/admin";

export const metadata = { title: "Agent" };

export default function AssistantPage() {
  const ready = agentReady();
  const backup = !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  return (
    <>
      <PageHeader section="Research" title="Agent">
        Describe an idea in plain words. The agent picks the test, runs it on the engine (backtest grid, in and out of sample validation,
        time of day study or its own Python in a sandbox) and shows every combination&apos;s metrics. Use Save as strategy on your message to keep the idea.
        The same chat opens from the button at
        the bottom right of every page, and Claude Code or any AI can drive the same tools through the API. It runs gpt-oss-120b on free plans, Groq first{backup ? " with Cloudflare as backup" : ""}, so it can
        reach a daily limit and stop until the next day.
      </PageHeader>
      <AssistantClient ready={ready} />
    </>
  );
}
