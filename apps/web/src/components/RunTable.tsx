import Link from "next/link";
import type { listSearchRuns } from "@/lib/data";
import { num, pct, pf } from "@/lib/format";
import { RowActions } from "./RowActions";

type Row = Awaited<ReturnType<typeof listSearchRuns>>["rows"][number];
const WHO: Record<string, string> = { agent: "Agent", api: "API", mcp: "MCP", app: "Site" };
const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** Running profit as a small line, with the zero level. Decorative: the figures beside it say the same. */
function Spark({ line }: { line: number[] }) {
  const top = Math.max(0, ...line), low = Math.min(0, ...line), y = (v: number) => 28 - (24 * (v - low)) / (top - low || 1);
  const last = line[line.length - 1] ?? 0;
  const positive = last >= 0;
  const pts = line.map((v, i) => `${(100 * i) / Math.max(1, line.length - 1)},${y(v)}`).join(" ");
  const zeroY = y(0);
  const toneClass = positive ? "stroke-gain" : "stroke-loss";
  const fillClass = positive ? "fill-gain/15" : "fill-loss/15";
  return (
    <div className="relative h-8 w-24">
      <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-full w-full" aria-hidden>
        <line x2="100" y1={zeroY} y2={zeroY} className="stroke-line-strong" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        <polygon points={`0,${zeroY} ${pts} 100,${zeroY}`} className={fillClass} />
        <polyline points={pts} fill="none" className={toneClass} strokeWidth="1.75" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span
        aria-hidden
        className={`pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${positive ? "bg-gain" : "bg-loss"}`}
        style={{ left: "100%", top: `${(y(last) / 32) * 100}%` }}
      />
    </div>
  );
}

function Tests({ g }: { g: Row["glance"] }) {
  if (!g?.steps) return <span className="text-[13px] text-mute">Not run</span>;
  const all = g.passed === g.steps;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[13px] font-semibold ${
        g.failed
          ? "border-loss/35 bg-loss-soft text-loss"
          : all
            ? "border-gain/35 bg-gain-soft text-gain"
            : "border-line bg-raise text-dim"
      }`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${g.failed ? "bg-loss" : all ? "bg-gain" : "bg-mute"}`} />
      {g.passed} of {g.steps} passed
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
                  {r.rules && <span className="block text-[14px] text-dim md:truncate" title={r.rules}>{r.rules}</span>}
                  <span className="num block text-[14px] text-mute">{when(r.createdAt)} IST{full && `, ${WHO[r.via] ?? r.via}`}</span>
                  {g && !g.steps && r.outcome && <span className={`block text-[14px] ${r.outcome.bad ? "text-loss" : "text-dim"}`}>{r.outcome.text}{g.inSample && " The figures here are in sample."}</span>}
                  {/* a phone has no room for the columns, so the same figures sit under the name */}
                  <div className="mt-2 space-y-2 md:hidden">
                    {g ? <p className="num flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>Sharpe <b className={(g.sharpe ?? 0) < 0 ? "text-loss" : ""}>{num(g.sharpe)}</b></span>
                      <span>Profit factor <b>{pf(g.profit_factor, g.profit_factor_infinite)}</b></span>
                      <span>Max drawdown <b>{pct(g.max_drawdown_pct, 2)}</b></span>
                      <span>Trades <b>{g.total_trades.toLocaleString("en-US")}</b></span>
                      {g.steps ? <Tests g={g} /> : null}
                    </p> : <p className={r.outcome?.bad ? "text-loss" : "text-dim"}>{r.outcome?.text ?? "Open the run to read its result."}</p>}
                    <RowActions kind="run" id={r.id} name={r.title} deleted={deleted} editable={!/^(All stocks|Final exam on \d+ stocks):/.test(r.title)} />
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
                <td className="text-right max-md:hidden"><RowActions kind="run" id={r.id} name={r.title} deleted={deleted} editable={!/^(All stocks|Final exam on \d+ stocks):/.test(r.title)} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
