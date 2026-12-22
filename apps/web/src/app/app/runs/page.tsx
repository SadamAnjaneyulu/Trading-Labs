import Link from "next/link";
import { listSearchRuns, RUNS_PAGE } from "@/lib/data";
import { RunTable } from "@/components/RunTable";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Runs" };

export default async function Runs({ searchParams }: { searchParams: Promise<{ page?: string; deleted?: string }> }) {
  const sp = await searchParams;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1), deleted = sp.deleted === "1";
  const { total, removed, rows } = await listSearchRuns(page, deleted);
  const at = (n: number) => `/app/runs?page=${n}${deleted ? "&deleted=1" : ""}`;
  const pages = Math.max(1, Math.ceil(total / RUNS_PAGE));
  return (
    <>
      <PageHeader title={deleted ? "Deleted runs" : "Runs"}
        actions={deleted ? <Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link> : removed > 0 && <Link href="/app/runs?deleted=1" className="btn-ghost btn-sm">Deleted ({removed})</Link>}>
        {deleted ? "These are out of your lists. They still count as tries on their instrument, because each one looked at the data."
          : "Every test the server has run and stored, newest first. Open one to see its numbers and data fingerprint, or to attach it to a strategy."}
      </PageHeader>
      {!rows.length ? (
        <Empty title={total ? "No runs on this page" : deleted ? "No deleted runs" : removed ? "Every run is deleted" : "No test has been run yet"}>
          {total ? <Link href="/app/runs" className="underline">Back to the newest runs</Link> : <>Ask the <Link href="/app/assistant" className="underline">agent</Link> to backtest an idea.</>}
        </Empty>
      ) : (
        <RunTable rows={rows} deleted={deleted} full />
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center gap-3 text-[14.5px]" aria-label="Pages of runs">
          {page > 1 && <Link href={at(page - 1)} className="btn-ghost btn-sm">Newer</Link>}
          <span className="text-mute">Page {page} of {pages}, {total} runs</span>
          {page < pages && <Link href={at(page + 1)} className="btn-ghost btn-sm">Older</Link>}
        </nav>
      )}
    </>
  );
}
