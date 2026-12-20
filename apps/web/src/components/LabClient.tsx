"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { computeMetrics, saveLabResult } from "@/app/actions";
import type { EngineMetrics } from "@/lib/engine";
import { isNum, money, num, pct, pf } from "@/lib/format";
import { useOutput } from "./Output";
import { ErrorNote, Kpi, Saved } from "./ui";

export function LabClient({ strategies, dsrGate, top5Gate }: { strategies: { id: string; name: string }[]; dsrGate: number | null; top5Gate: number | null }) {
  const router = useRouter();
  const { log } = useOutput();
  const [csv, setCsv] = useState("");
  const [capital, setCapital] = useState("100000");
  const [dpy, setDpy] = useState<252 | 365>(252);
  const [trials, setTrials] = useState("1");
  const [trialSd, setTrialSd] = useState("0.5");
  const [m, setM] = useState<EngineMetrics | null>(null);
  const [usedCsv, setUsedCsv] = useState("");
  const [usedTrials, setUsedTrials] = useState(1);
  const [usedDpy, setUsedDpy] = useState<252 | 365>(252);
  const [err, setErr] = useState<string | null>(null);
  const [saveTo, setSaveTo] = useState(strategies[0]?.id ?? "");
  const [saveAs, setSaveAs] = useState<"backtest" | "forward">("backtest");
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const compute = () =>
    start(async () => {
      setErr(null);
      setSaved(null);
      const n = Math.max(1, Math.floor(Number(trials) || 1));
      const r = await computeMetrics({
        trades_csv: csv,
        capital: Number(capital),
        days_per_year: dpy,
        n_trials: n,
        trial_sharpe_sd_annual: Number(trialSd) || 0,
      });
      if (!r.ok) {
        setM(null);
        return setErr(r.error);
      }
      setM(r.data);
      setUsedCsv(csv);
      setUsedTrials(n);
      setUsedDpy(dpy);
      log(`Metrics lab: ${r.data.total_trades} trades, Sharpe ${num(r.data.sharpe)}, PF ${pf(r.data.profit_factor, r.data.profit_factor_infinite)}, DSR ${num(r.data.dsr, 3)} with N=${n}`);
      if (r.data.rejected_lines > 0) log(`  ${r.data.rejected_lines} line(s) skipped as not date,pnl`);
    });

  const save = () =>
    start(async () => {
      if (!m) return;
      setErr(null);
      setSaved(null);
      const r = await saveLabResult({
        strategyId: saveTo,
        as: saveAs,
        metrics: {
          trades: m.total_trades,
          win: m.win_rate,
          pf: m.profit_factor,
          pfInfinite: m.profit_factor_infinite,
          sharpe: m.sharpe,
          ret: m.return_pct,
          dd: m.max_drawdown_pct,
          tpd: m.trades_per_day,
        },
        tradesCsv: saveAs === "backtest" ? usedCsv : undefined,
        dsr: m.dsr,
        top5: m.top5_share,
        trials: usedTrials,
        daysPerYear: usedDpy,
      });
      if (!r.ok) return setErr(r.error);
      setSaved(`Saved to ${r.data.name} as ${saveAs}`);
      log(`Saved ${saveAs} metrics to ${r.data.name}`);
      router.refresh();
    });

  const dsrTone = m && isNum(m.dsr) && dsrGate != null ? (m.dsr >= dsrGate ? "text-gain" : "text-loss") : "";

  return (
    <div className="space-y-5">
      <section className="panel space-y-4">
        <h2 className="panel-title">Trade list</h2>
        <label className="field">
          Trades, one per line
          <textarea
            className="input num text-[12px]"
            rows={10}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            placeholder={"2025-01-02,1250\n2025-01-03,-480\n2025-01-03 14:35,310"}
          />
          <span className="hint font-normal">
            Each line is date,pnl. The date is YYYY-MM-DD with an optional time. P&amp;L is after commission and slippage, at the size you trade.
            Comma, semicolon or tab separated; a header line is skipped.
          </span>
        </label>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <label className="field">
            Starting capital
            <input className="input num" inputMode="decimal" value={capital} onChange={(e) => setCapital(e.target.value)} />
          </label>
          <label className="field">
            Days per year
            <select className="input" value={dpy} onChange={(e) => setDpy(Number(e.target.value) as 252 | 365)}>
              <option value={252}>252, exchange days</option>
              <option value={365}>365, crypto</option>
            </select>
          </label>
          <label className="field">
            Combinations searched (N)
            <input className="input num" inputMode="numeric" value={trials} onChange={(e) => setTrials(e.target.value)} />
          </label>
          <label className="field">
            Spread of trial Sharpes (annual std)
            <input className="input num" inputMode="decimal" value={trialSd} onChange={(e) => setTrialSd(e.target.value)} />
          </label>
        </div>
        <button className="btn-primary" type="button" onClick={compute} disabled={pending || !csv.trim()}>
          {pending ? "Computing" : "Compute metrics"}
        </button>
        <p className="hint">
          Sharpe uses daily P&amp;L divided by starting capital, with flat days filled as zero across the whole date range, times the square
          root of days per year. Return and drawdown are on fixed capital without compounding. The deflated Sharpe compares your Sharpe
          with the best one you would expect from N tries of pure noise, so N must be the true count of combinations you tested, and the
          spread should be the standard deviation of annual Sharpe across those tries.
        </p>
      </section>

      {err && <ErrorNote>{err}</ErrorNote>}

      {m && (
        <section className="panel space-y-5">
          {m.rejected_lines > 0 && (
            <p className="text-[13px] text-caution">
              {m.rejected_lines} line(s) were skipped because they are not date,pnl. First one: <code>{m.rejected_examples[0]}</code>
            </p>
          )}
          <div>
            <h2 className="panel-title">Desk metrics</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
              <Kpi label="Total trades" value={m.total_trades} accent />
              <Kpi label="Win rate" value={pct(m.win_rate)} />
              <Kpi label="Profit factor" value={pf(m.profit_factor, m.profit_factor_infinite)} />
              <Kpi label="Sharpe" value={num(m.sharpe)} />
              <Kpi label="Return" value={pct(m.return_pct, 2)} />
              <Kpi label="Max drawdown" value={pct(m.max_drawdown_pct, 2)} note={money(m.max_drawdown_usd)} />
              <Kpi label="Trades per day" value={num(m.trades_per_day)} />
            </div>
          </div>
          <div>
            <h2 className="panel-title">Selection bias</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <Kpi label="Probability Sharpe above 0" value={num(m.psr, 3)} />
              <Kpi label="Best Sharpe expected from noise" value={num(m.null_best_sharpe)} note={`for N = ${usedTrials}`} />
              <Kpi label="Deflated Sharpe (DSR)" value={<span className={dsrTone}>{num(m.dsr, 3)}</span>} note={dsrGate != null ? `your gate: ${dsrGate}` : undefined} />
              <Kpi label="Daily skew" value={num(m.skew)} />
              <Kpi label="Daily kurtosis" value={num(m.kurtosis)} note="normal = 3" />
              <Kpi label="Days in sample" value={m.days} />
            </div>
          </div>
          <div>
            <h2 className="panel-title">Fragility</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <Kpi label="Best trade share of P&L" value={pct(m.top1_share)} />
              <Kpi
                label="Top 5 trades share"
                value={<span className={isNum(m.top5_share) && top5Gate != null && m.top5_share > top5Gate ? "text-loss" : ""}>{pct(m.top5_share)}</span>}
              />
              <Kpi label="Top 10 trades share" value={pct(m.top10_share)} />
              <Kpi label="Longest losing run" value={m.longest_loss_streak} />
              <Kpi label="Longest winning run" value={m.longest_win_streak} />
              <Kpi label="Average win and loss" value={`${num(m.avg_win, 0)} / ${num(m.avg_loss, 0)}`} />
            </div>
            {m.net_pnl <= 0 && <p className="hint mt-2">Net P&amp;L is not positive, so the top trade shares are not meaningful.</p>}
          </div>
          <div className="border-t border-line pt-4">
            {strategies.length === 0 ? (
              <p className="hint">Create a strategy first, then come back to save these results to it.</p>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                <label className="field">
                  Save to strategy
                  <select className="input" value={saveTo} onChange={(e) => { setSaveTo(e.target.value); setSaved(null); }}>
                    {strategies.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  As
                  <select className="input" value={saveAs} onChange={(e) => { setSaveAs(e.target.value as "backtest" | "forward"); setSaved(null); }}>
                    <option value="backtest">Backtest, and store the trade list</option>
                    <option value="forward">Forward, paper or live</option>
                  </select>
                </label>
                <button className="btn-primary" type="button" onClick={save} disabled={pending || !saveTo}>
                  {pending ? "Saving" : "Save to strategy"}
                </button>
                {saved && <Saved>{saved}</Saved>}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
