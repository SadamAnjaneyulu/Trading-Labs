import Link from "next/link";
import { listSearchRuns, RUNS_PAGE } from "@/lib/data";
import { RunTable } from "@/components/RunTable";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Runs" };

export default async function Runs({ searchParams }: { searchParams: Promise<{ page?: string; deleted?: string; q?: string }> }) {
  const sp = await searchParams;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1), deleted = sp.deleted === "1";
  const q = (sp.q ?? "").slice(0, 80);
  const { total, removed, rows } = await listSearchRuns(page, deleted, q);
  const at = (n: number) => `/app/runs?${new URLSearchParams({ page: String(n), ...(deleted ? { deleted: "1" } : {}), ...(q ? { q } : {}) })}`;
  const pages = Math.max(1, Math.ceil(total / RUNS_PAGE));
  return (
    <>
      <PageHeader title={deleted ? "Deleted runs" : "Runs"}
        actions={<>
          {deleted ? <Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link> : removed > 0 && <Link href="/app/runs?deleted=1" className="btn-ghost btn-sm">Deleted ({removed})</Link>}
          <Link href="/app/strategies/new" className="btn-primary btn-sm">New test</Link>
        </>}>
        {deleted ? "Deleted runs still count as tries on their instrument." : null}
      </PageHeader>
      <form className="mb-4 flex flex-wrap items-center gap-2" role="search" aria-label="Find runs">
        {deleted && <input type="hidden" name="deleted" value="1" />}
        <input name="q" defaultValue={q} placeholder="Find a run by its name, like NIFTY or opening range" className="input max-w-md" aria-label="Find a run" />
        <button type="submit" className="btn">Find</button>
        {q && <Link href={deleted ? "/app/runs?deleted=1" : "/app/runs"} className="btn-ghost btn-sm">Clear</Link>}
        <span className="num ml-auto text-label text-mute">{total.toLocaleString("en-US")} {total === 1 ? "run" : "runs"}{q && ` match "${q}"`}</span>
      </form>
      {!rows.length ? (
        <Empty title={q && !total ? `No run matches "${q}"` : total ? "No runs on this page" : deleted ? "No deleted runs" : removed ? "Every run is deleted" : "No test has been run yet"}>
          {total ? <Link href="/app/runs" className="underline">Back to the newest runs</Link> : <>Ask the <Link href="/app/assistant" className="underline">agent</Link> to backtest an idea.</>}
        </Empty>
      ) : (
        <RunTable rows={rows} deleted={deleted} full />
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center gap-3 text-label" aria-label="Pages of runs">
          {page > 1 && <Link href={at(page - 1)} className="btn-ghost btn-sm">Newer</Link>}
          <span className="text-mute">Page {page} of {pages}, {total} runs</span>
          {page < pages && <Link href={at(page + 1)} className="btn-ghost btn-sm">Older</Link>}
        </nav>
      )}
    </>
  );
}
