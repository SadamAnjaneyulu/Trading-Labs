import Link from "next/link";
import { listSearchRuns, RUNS_PAGE } from "@/lib/data";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Runs" };

const WHO: Record<string, string> = { agent: "Agent", api: "API", mcp: "MCP", app: "Site" };

export default async function Runs({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const page = Math.max(1, Math.floor(Number((await searchParams).page)) || 1);
  const { total, rows } = await listSearchRuns(page);
  const pages = Math.max(1, Math.ceil(total / RUNS_PAGE));
  return (
    <>
      <PageHeader section="Research" title="Runs">
        Every test the server has run and stored, newest first. Open one to see its numbers and data fingerprint, or to attach it to a strategy.
      </PageHeader>
      {!rows.length ? (
        <Empty title={total ? "No runs on this page" : "No test has been run yet"}>
          {total ? <Link href="/app/runs" className="underline">Back to the newest runs</Link> : <>Ask the <Link href="/app/assistant" className="underline">agent</Link> to backtest an idea.</>}
        </Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Test</th>
                <th>When (IST)</th>
                <th className="text-right">Combinations</th>
                <th>Run by</th>
                <th>Strategy</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/app/runs/${r.id}`} className="underline">{r.label || "Stored run"}</Link></td>
                  <td className="num whitespace-nowrap">{r.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</td>
                  <td className="num">{r.combinations.toLocaleString("en-US")}</td>
                  <td>{WHO[r.via] ?? r.via}</td>
                  <td>{r.strategy ? <Link href={`/app/strategies/${r.strategy.id}`} className="underline">{r.strategy.name}</Link> : <span className="text-mute">none</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-4 flex items-center gap-3 text-[13px]" aria-label="Pages of runs">
          {page > 1 && <Link href={`/app/runs?page=${page - 1}`} className="btn-ghost btn-sm">Newer</Link>}
          <span className="text-mute">Page {page} of {pages}, {total} runs</span>
          {page < pages && <Link href={`/app/runs?page=${page + 1}`} className="btn-ghost btn-sm">Older</Link>}
        </nav>
      )}
    </>
  );
}
