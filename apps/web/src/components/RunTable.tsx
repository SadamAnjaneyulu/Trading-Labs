import Link from "next/link";
import type { listSearchRuns } from "@/lib/data";
import { num, pct, pf } from "@/lib/format";
import { RowActions } from "./RowActions";

type Row = Awaited<ReturnType<typeof listSearchRuns>>["rows"][number];
const WHO: Record<string, string> = { agent: "Agent", api: "API", mcp: "MCP", app: "Site" };
const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** Running profit as a small line, with the zero level. Decorative: the figures beside it say the same. */
function Spark({ line }: { line: number[] }) {
  const top = Math.max(0, ...line), low = Math.min(0, ...line), y = (v: number) => 30 - (28 * (v - low)) / (top - low || 1);
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-8 w-24" aria-hidden>
      <line x2="100" y1={y(0)} y2={y(0)} className="stroke-line-strong" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <polyline points={line.map((v, i) => `${(100 * i) / (line.length - 1)},${y(v)}`).join(" ")} fill="none" className="stroke-accent" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Tests({ g }: { g: Row["glance"] }) {
  if (!g?.steps) return <span className="text-mute">Not run</span>;
  const all = g.passed === g.steps;
  const tone = g.failed ? "bg-loss-soft text-loss" : all ? "bg-gain-soft text-gain" : "bg-caution/15 text-caution";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-label">
      <span aria-hidden className={`grid size-5 place-items-center rounded-full text-caption font-bold ${tone}`}>{g.failed ? "✕" : all ? "✓" : "!"}</span>
      <span className={g.failed ? "text-loss" : "text-dim"}><span className="num">{g.passed}</span> of <span className="num">{g.steps}</span> passed</span>
    </span>
  );
}

/** Stored runs with the figures of the one version tested. A search shows how many versions it had and names none. */
export function RunTable({ rows, deleted = false, full = false }: { rows: Row[]; deleted?: boolean; full?: boolean }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Test</th><th className="max-md:hidden">Profit</th><th className="text-right max-md:hidden">Sharpe</th><th className="text-right max-md:hidden">Profit factor</th><th className="text-right max-md:hidden">Max drawdown</th><th className="text-right max-md:hidden">Trades</th><th className="max-md:hidden">Tests</th>
            {full && <><th className="text-right max-md:hidden">Versions</th><th className="max-md:hidden">Strategy</th></>}
            <th className="max-md:hidden"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const g = r.glance;
            return (
              <tr key={r.id}>
                <td className="max-w-[24rem] !whitespace-normal">
                  <Link href={`/app/runs/${r.id}`} className="font-medium text-text hover:text-accent hover:underline">{r.title}</Link>
                  {r.rules && <span className="block text-label text-dim md:truncate" title={r.rules}>{r.rules}</span>}
                  <span className="num block text-label text-mute">{when(r.createdAt)} IST{full && `, ${WHO[r.via] ?? r.via}`}</span>
                  {g && !g.steps && r.outcome && <span className={`block text-label ${r.outcome.bad ? "text-loss" : "text-dim"}`}>{r.outcome.text}{g.inSample && " The figures here are in sample."}</span>}
                  {/* a phone has no room for the columns, so the same figures sit under the name */}
                  <div className="mt-2 space-y-2 md:hidden">
                    {g ? <p className="num flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>Sharpe <b className={(g.sharpe ?? 0) < 0 ? "text-loss" : ""}>{num(g.sharpe)}</b></span>
                      <span>Profit factor <b>{pf(g.profit_factor, g.profit_factor_infinite)}</b></span>
                      <span>Max drawdown <b>{pct(g.max_drawdown_pct, 2)}</b></span>
                      <span>Trades <b>{g.total_trades.toLocaleString("en-US")}</b></span>
                      {g.steps ? <Tests g={g} /> : null}
                    </p> : <p className={r.outcome?.bad ? "text-loss" : "text-dim"}>{r.outcome?.text ?? "Open the run to read its result."}</p>}
                    <RowActions kind="run" id={r.id} name={r.title} deleted={deleted} editable={!/^(All stocks|Time windows|Agent chat|Final exam on \d+ stocks):/.test(r.title)} />
                  </div>
                </td>
                {g ? <>
                  <td className="max-md:hidden">{g.line ? <Spark line={g.line} /> : <span className="text-mute">—</span>}</td>
                  <td className={`num max-md:hidden ${(g.sharpe ?? 0) < 0 ? "text-loss" : ""}`}>{num(g.sharpe)}</td>
                  <td className="num max-md:hidden">{pf(g.profit_factor, g.profit_factor_infinite)}</td>
                  <td className="num max-md:hidden">{pct(g.max_drawdown_pct, 2)}</td>
                  <td className="num max-md:hidden">{g.total_trades.toLocaleString("en-US")}</td>
                </> : <td colSpan={5} className={`!whitespace-normal max-md:hidden ${r.outcome?.bad ? "text-loss" : "text-dim"}`}>{r.outcome?.text ?? "Open the run to read its result."}</td>}
                <td className="max-md:hidden"><Tests g={g} /></td>
                {full && <>
                  <td className="num max-md:hidden">{r.combinations.toLocaleString("en-US")}</td>
                  <td className="max-md:hidden">{r.strategy ? <Link href={`/app/strategies/${r.strategy.id}`} className="underline">{r.strategy.name}</Link> : <span className="text-mute">None</span>}</td>
                </>}
                <td className="text-right max-md:hidden"><RowActions kind="run" id={r.id} name={r.title} deleted={deleted} editable={!/^(All stocks|Time windows|Agent chat|Final exam on \d+ stocks):/.test(r.title)} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
