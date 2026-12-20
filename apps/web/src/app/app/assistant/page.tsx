import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Research agent" };

export default function AssistantPage() {
  const ready = !!process.env.GROQ_API_KEY || !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  const backup = !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  return (
    <>
      <PageHeader section="Research" title="Research agent">
        Describe a test in plain words. The agent reads your market data, runs the backtest grid on the engine and shows every
        combination&apos;s metrics. It runs gpt-oss-120b on free plans, Groq first{backup ? " with Cloudflare as backup" : ""}, so it can
        reach a daily limit and stop until the next day.
      </PageHeader>
      <AssistantClient ready={ready} />
    </>
  );
}
