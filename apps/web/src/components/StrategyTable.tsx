import Link from "next/link";
import { STAGES, stageName } from "@/lib/constants";
import type { StrategyRow } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { num, pct, pf } from "@/lib/format";
import type { GateThresholds } from "@/lib/constants";
import { RowActions } from "./RowActions";
import { GateBadge } from "./ui";

const PATH = STAGES.filter((s) => s.id !== "killed");

/** Where a strategy stands on the research path, idea to live, as one bar per stage. */
function StageTrack({ stage }: { stage: string }) {
  const at = PATH.findIndex((s) => s.id === stage), killed = stage === "killed";
  return (
    <span aria-hidden className="mt-1 flex gap-[3px]">
      {PATH.map((s, i) => <span key={s.id} className={`h-[3px] w-3 rounded-[1px] ${killed ? "bg-loss/50" : i <= at ? "bg-accent" : "bg-line"}`} />)}
    </span>
  );
}

/** The registry table: identity, stage, the seven desk metrics, gate verdict. */
export function StrategyTable({ rows, gates }: { rows: StrategyRow[]; gates: GateThresholds }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Strategy</th>
            <th><span className="sr-only">Actions</span></th>
            <th>Market</th>
            <th>Stage</th>
            <th className="text-right">Trades</th>
            <th className="text-right">Win rate</th>
            <th className="text-right">Profit factor</th>
            <th className="text-right">Sharpe</th>
            <th className="text-right">Return</th>
            <th className="text-right">Max DD</th>
            <th className="text-right">Trades/day</th>
            <th>Gates</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const b = s.backtest;
            return (
              <tr key={s.id} className="hover:bg-raise">
                <td>
                  <Link href={`/app/strategies/${s.id}`} className="font-medium hover:text-accent">
                    {s.name}
                  </Link>
                  {s.instrument && <span className="chip ml-2">{s.instrument}</span>}
                </td>
                <td>
                  <RowActions kind="strategy" id={s.id} name={s.name} />
                </td>
                <td className="text-dim">{s.market}</td>
                <td className="text-dim">
                  <span className="block">{stageName(s.stage)}</span>
                  <StageTrack stage={s.stage} />
                </td>
                <td className="num">{num(b.trades, 0)}</td>
                <td className="num">{pct(b.win)}</td>
                <td className="num">{pf(b.pf, b.pfInfinite)}</td>
                <td className="num">{num(b.sharpe)}</td>
                <td className={`num ${typeof b.ret === "number" ? (b.ret < 0 ? "text-loss" : b.ret > 0 ? "text-gain" : "") : ""}`}>{pct(b.ret)}</td>
                <td className="num">{pct(b.dd)}</td>
                <td className="num">{num(b.tpd)}</td>
                <td>
                  <GateBadge v={evaluateGates(s.validation, gates)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
