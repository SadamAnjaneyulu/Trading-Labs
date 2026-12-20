import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "AI assistant" };

export default function AssistantPage() {
  const ready = !!process.env.GROQ_API_KEY || !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  const backup = !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  return (
    <>
      <PageHeader section="Research" title="AI assistant">
        Ask for a backtest in plain words. The agent reads the data lake, runs strategy templates on the engine and shows every combination's metrics. It runs gpt-oss-120b on free plans: Groq first
        {backup ? ", Cloudflare as backup" : ""}. Free plans have daily limits, so it can stop for the day.
      </PageHeader>
      <AssistantClient ready={ready} />
    </>
  );
}
