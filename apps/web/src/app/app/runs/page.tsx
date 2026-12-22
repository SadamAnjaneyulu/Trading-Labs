import Link from "next/link";
import { listSearchRuns, RUNS_PAGE } from "@/lib/data";
import { RowActions } from "@/components/RowActions";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Runs" };

const WHO: Record<string, string> = { agent: "Agent", api: "API", mcp: "MCP", app: "Site" };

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
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Test</th>
                <th>When (IST)</th>
                <th className="!text-right">Combinations</th>
                <th>Run by</th>
                <th>Strategy</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/app/runs/${r.id}`} className="underline">{r.title}</Link>{r.rules && <span className="block max-w-[28rem] truncate text-[12.5px] text-dim" title={r.rules}>{r.rules}</span>}</td>
                  <td className="font-mono">{r.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</td>
                  <td className="num">{r.combinations.toLocaleString("en-US")}</td>
                  <td>{WHO[r.via] ?? r.via}</td>
                  <td>{r.strategy ? <Link href={`/app/strategies/${r.strategy.id}`} className="underline">{r.strategy.name}</Link> : <span className="text-mute">none</span>}</td>
                  <td><RowActions kind="run" id={r.id} name={r.title} deleted={deleted} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center gap-3 text-[13px]" aria-label="Pages of runs">
          {page > 1 && <Link href={at(page - 1)} className="btn-ghost btn-sm">Newer</Link>}
          <span className="text-mute">Page {page} of {pages}, {total} runs</span>
          {page < pages && <Link href={at(page + 1)} className="btn-ghost btn-sm">Older</Link>}
        </nav>
      )}
    </>
  );
}
