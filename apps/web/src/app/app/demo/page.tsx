import { auth } from "@/auth";
import { DemoWorkflow } from "@/components/DemoWorkflow";
import { PageHeader } from "@/components/ui";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { demoBook, demoStrategy } from "@/lib/demoStore";

export const metadata = { title: "Research demo" };

export default async function ResearchDemo() {
  const session = await auth();
  const userId = isAdminEmail(session?.user?.email) ? session?.user?.id : undefined;
  const strategy = userId ? await demoStrategy(userId) : null;
  const book = strategy ? await demoBook(strategy.id) : null;
  return (
    <>
      <PageHeader section="Research" title="Research demo">
        Load a synthetic futures series, test an opening range breakout, then see how the same idea behaves under prop rules and paper execution.
      </PageHeader>
      {userId ? <DemoWorkflow agentAvailable={agentReady()} initialStrategy={strategy} initialBook={book} /> :
        <p className="panel text-dim">Sign in as a desk admin to load synthetic data and run the demo.</p>}
    </>
  );
}
