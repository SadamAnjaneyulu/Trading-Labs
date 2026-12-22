import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/auth";
import { getSearchRun } from "@/lib/data";
import { agentReady } from "@/lib/admin";
import { ChangeInWords, EditRun } from "@/components/EditRun";
import { PageHeader } from "@/components/ui";
import { runTitle, TEMPLATE_NAMES } from "@/lib/runView";
import { lockStart } from "@/lib/research/tools";
import { editPlan } from "@/lib/runEdit";

export const metadata = { title: "Edit a test" };

/** Changes a stored test and runs it as a new one. ?v= starts from one version of a search. */
export default async function EditRunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string }> }) {
  const [run, userId] = await Promise.all([getSearchRun((await params).id), requireUserId()]);
  if (!run) notFound();
  const v = Math.floor(Number((await searchParams).v)) || undefined;
  const first = editPlan(run, v);
  if (v && !first) notFound();
  const heldFrom = first && (await lockStart(userId, first));
  const plan = first && editPlan(run, v, Boolean(heldFrom));
  return (
    <>
      <PageHeader title={plan ? `Edit ${plan.template ? (TEMPLATE_NAMES[plan.template] ?? plan.template) : "strategy"} on ${plan.symbol}` : "Edit this run"}
        actions={<Link href={`/app/runs/${run.id}`} className="btn-ghost btn-sm">Back to the run</Link>}>
        {plan ? `Starts from ${runTitle(run.label)}${v ? `, version ${v}` : ""}. Every edit is saved as a new run.` : runTitle(run.label)}
      </PageHeader>
      <div className="space-y-5">
        {plan && <EditRun runId={run.id} version={v} plan={plan} heldFrom={heldFrom} />}
        {agentReady() && <ChangeInWords runId={run.id} label={run.label} plan={plan} only={!plan} />}
      </div>
    </>
  );
}
