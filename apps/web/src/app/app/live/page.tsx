import Link from "next/link";
import { listPlatforms, listStrategies } from "@/lib/data";
import { AutoRefresh } from "@/components/AutoRefresh";
import { PlatformRunners } from "@/components/PlatformRunners";
import { stageName } from "@/lib/constants";
import { isNum, num, pct, pf } from "@/lib/format";
import { Empty, PageHeader } from "@/components/ui";

export const metadata = { title: "Live" };

export default async function Live() {
  const rows = (await listStrategies()).filter((r) => r.stage === "live" || r.stage === "paper");
  const platforms = await listPlatforms();
  return (
    <>
      <PageHeader title="Live" actions={<Link className="btn" href="/app/prop">Check strategy health</Link>}>
        Forward results beside the backtest they came from. Retention is forward Sharpe divided by backtest Sharpe. A large
        drop is usually the first sign that the backtest edge was selection noise or curve fitting.
      </PageHeader>
      <h2 className="mb-2 text-[19px] font-bold">Futures platforms</h2>
      {platforms.runners.length === 0 ? (
        <div className="panel mb-6">
          <Empty title="No computer connected yet" action={<Link className="btn" href="/app/brokers#platforms">Set up NinjaTrader or TopstepX</Link>}>
            Orders are sent by a small program on your own computer, not by this site. Set it up once and it appears here, where you
            choose a tested strategy and press Run.
          </Empty>
        </div>
      ) : (
        <div className="mb-6">
          <AutoRefresh seconds={5} />
          <PlatformRunners {...platforms} />
        </div>
      )}
      <h2 className="mb-2 text-[19px] font-bold">Forward results</h2>
      {rows.length === 0 ? (
        <div className="panel">
          <Empty title="Nothing in paper or live yet">
            When a strategy clears validation and its locked out of sample test, set its stage to Paper on its page and record forward
            results there. They appear here beside the backtest.
          </Empty>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Strategy</th>
                <th>Stage</th>
                <th>Since</th>
                <th className="text-right">Forward trades</th>
                <th className="text-right">Forward Sharpe</th>
                <th className="text-right">Backtest Sharpe</th>
                <th className="text-right">Retention</th>
                <th className="text-right">Forward PF</th>
                <th className="text-right">Backtest PF</th>
                <th className="text-right">Forward DD</th>
                <th className="text-right">Backtest DD</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const f = s.forward;
                const b = s.backtest;
                const r = isNum(f.sharpe) && isNum(b.sharpe) && b.sharpe > 0 ? f.sharpe / b.sharpe : null;
                const tone = r == null ? "" : r >= 0.6 ? "text-gain" : r >= 0.3 ? "text-caution" : "text-loss";
                return (
                  <tr key={s.id} className="hover:bg-raise">
                    <td>
                      <Link href={`/app/strategies/${s.id}`} className="font-medium hover:text-accent">
                        {s.name}
                      </Link>
                    </td>
                    <td className="text-dim">{stageName(s.stage)}</td>
                    <td className="text-dim">{f.since || "Not set"}</td>
                    <td className="num">{num(f.trades, 0)}</td>
                    <td className="num">{num(f.sharpe)}</td>
                    <td className="num">{num(b.sharpe)}</td>
                    <td className={`num ${tone}`}>{r == null ? "n/a" : `${Math.round(r * 100)}%`}</td>
                    <td className="num">{pf(f.pf, f.pfInfinite)}</td>
                    <td className="num">{pf(b.pf, b.pfInfinite)}</td>
                    <td className="num">{pct(f.dd)}</td>
                    <td className="num">{pct(b.dd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint mt-3">Retention is shown only when the backtest Sharpe is above zero. Green is 60% or more, amber 30% to 60%, red below 30%.</p>
    </>
  );
}
