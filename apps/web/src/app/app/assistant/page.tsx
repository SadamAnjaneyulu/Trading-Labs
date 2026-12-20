import { AssistantClient } from "@/components/AssistantClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "AI assistant" };

export default function AssistantPage() {
  const ready = !!process.env.GROQ_API_KEY || !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  const backup = !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  return (
    <>
      <PageHeader section="Research" title="AI assistant">
        Ask what market data a test needs and how to get it, or get help with code and research design. It runs gpt-oss-120b on free plans: Groq first
        {backup ? ", Cloudflare as backup" : ""}. Free plans have daily limits, so it can stop for the day.
      </PageHeader>
      <AssistantClient ready={ready} />
    </>
  );
}
