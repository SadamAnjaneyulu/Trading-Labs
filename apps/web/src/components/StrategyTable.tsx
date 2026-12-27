import Link from "next/link";
import { stageName } from "@/lib/constants";
import type { StrategyRow } from "@/lib/data";
import { evaluateGates } from "@/lib/gates";
import { num, pct, pf } from "@/lib/format";
import type { GateThresholds } from "@/lib/constants";
import { RowActions } from "./RowActions";
import { GateBadge } from "./ui";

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
                  <Link href={`/app/strategies/${s.id}`} className="font-semibold text-text hover:text-accent hover:underline">
                    {s.name}
                  </Link>
                  {s.instrument && <span className="chip ml-2 !py-px !text-[12px]">{s.instrument}</span>}
                </td>
                <td>
                  <RowActions kind="strategy" id={s.id} name={s.name} />
                </td>
                <td className="text-dim">{s.market}</td>
                <td><span className="chip !bg-desk !text-[12.5px]">{stageName(s.stage)}</span></td>
                <td className="num">{num(b.trades, 0)}</td>
                <td className="num">{pct(b.win)}</td>
                <td className="num font-medium">{pf(b.pf, b.pfInfinite)}</td>
                <td className={`num font-semibold ${typeof b.sharpe === "number" ? (b.sharpe > 0 ? "text-gain" : b.sharpe < 0 ? "text-loss" : "") : ""}`}>{num(b.sharpe)}</td>
                <td className={`num font-medium ${typeof b.ret === "number" ? (b.ret > 0 ? "text-gain" : b.ret < 0 ? "text-loss" : "") : ""}`}>{pct(b.ret)}</td>
                <td className="num text-dim">{pct(b.dd)}</td>
                <td className="num text-dim">{num(b.tpd)}</td>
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
