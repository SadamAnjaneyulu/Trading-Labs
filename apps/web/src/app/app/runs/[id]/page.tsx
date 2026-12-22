import Link from "next/link";
import { notFound } from "next/navigation";
import { getSearchRun } from "@/lib/data";
import { StoredRows, ToolResultView } from "@/components/ResearchResults";
import { PageHeader } from "@/components/ui";
import { proof, storedResult } from "@/lib/storedRun";
import { lotWarning } from "@/lib/baseCosts";

export const metadata = { title: "Stored run" };

/** One research run exactly as it was saved, so a number seen in chat can be checked against it. */
export default async function Run({ params }: { params: Promise<{ id: string }> }) {
  const run = await getSearchRun((await params).id);
  if (!run) notFound();
  const card = storedResult(run);
  const summary = (run.summary ?? {}) as { via?: string; rows?: object[] };
  const dataset = (run.dataset ?? {}) as { symbol?: unknown; execution?: unknown };
  const lot = lotWarning(dataset.symbol, dataset.execution);
  const facts: [string, string][] = [
    ["Run id", run.id],
    ["Saved", `${run.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium" })} IST`],
    ["Run by", summary.via ?? "unknown"],
    ["Combinations", String(run.combinations)],
    ...proof(run.dataset),
  ];
  return (
    <>
      <PageHeader section="Research ledger" title={run.label || "Stored run"} actions={<Link href="/app/assistant" className="btn-ghost btn-sm">Back to the agent</Link>}>
        Saved by the server when the test ran. The model cannot write or change it.
      </PageHeader>
      <dl className="mb-4 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[max-content_1fr]">
        {facts.map(([k, v]) => (
          <div key={k} className="contents"><dt className="text-mute">{k}</dt><dd className="num break-all">{v}</dd></div>
        ))}
      </dl>
      {lot && <p className="mb-3 text-[13px] text-loss">{lot}</p>}
      {card ? <ToolResultView tool={card.tool} result={card.result} /> : <StoredRows rows={summary.rows} />}
      <details className="mt-4">
        <summary className="cursor-pointer text-[13px] text-dim">Everything stored for this run</summary>
        <pre className="mt-2 max-h-96 overflow-auto rounded-[10px] border border-line bg-panel p-3 text-[12px]">{JSON.stringify({ grid: run.grid, dataset: run.dataset, summary: run.summary }, null, 2)}</pre>
      </details>
    </>
  );
}
