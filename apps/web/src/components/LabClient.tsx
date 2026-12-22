"use client";

import Link from "next/link";
import { cash, currencyFor, SOURCES } from "@/lib/propDesk";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Diagnostics } from "./ResearchCharts";
import type { PerformanceChart } from "@/lib/charts";
import { chartPerformance, computeMetrics, saveLabResult } from "@/app/actions";
import type { EngineMetrics } from "@/lib/engine";
import { isNum, num, pct, pf } from "@/lib/format";
import { useOutput } from "./Output";
import { ErrorNote, Kpi, Saved } from "./ui";

export function LabClient({ strategies, dsrGate, top5Gate }: { strategies: { id: string; name: string; market: string }[]; dsrGate: number | null; top5Gate: number | null }) {
  const router = useRouter();
  const { log } = useOutput();
  const [csv, setCsv] = useState("");
  const [capital, setCapital] = useState("100000");
  const [dpy, setDpy] = useState<252 | 365>(252);
  const [trials, setTrials] = useState("1");
  const [trialSd, setTrialSd] = useState("0.5");
  const [m, setM] = useState<EngineMetrics | null>(null);
  const [chart, setChart] = useState<PerformanceChart | null>(null);
  const [usedCsv, setUsedCsv] = useState("");
  const [usedTrials, setUsedTrials] = useState(1);
  const [usedDpy, setUsedDpy] = useState<252 | 365>(252);
  const [err, setErr] = useState<string | null>(null);
  const [saveTo, setSaveTo] = useState(strategies[0]?.id ?? "");
  const [saveAs, setSaveAs] = useState<"backtest" | "forward">("backtest");
  const [source, setSource] = useState<(typeof SOURCES)[number]>("Generic CSV");
  const [mode, setMode] = useState<"paper" | "live">("paper");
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
      const plot = await chartPerformance({ csv, capital: Number(capital), annual: dpy, window: 20, extra: 0 });
      setChart(plot.ok ? plot.data : null);
      if (!plot.ok) log("Chart unavailable · " + plot.error);
      setM(r.data);
      setUsedCsv(csv);
      setUsedTrials(n);
      setUsedDpy(dpy);
      log(`Import trades: ${r.data.total_trades} trades, Sharpe ${num(r.data.sharpe)}, PF ${pf(r.data.profit_factor, r.data.profit_factor_infinite)}, DSR ${num(r.data.dsr, 3)} with N=${n}`);
      if (r.data.rejected_lines > 0) log(`  ${r.data.rejected_lines} line(s) skipped as not date,pnl`);
    });

  const save = () =>
    start(async () => {
      if (!m) return;
      if (csv !== usedCsv) return setErr("The list changed. Recompute before saving.");
      if (saveAs === "forward" && !window.confirm(`Replace the complete forward history for ${strategies.find(s => s.id === saveTo)?.name} with ${m.total_trades} ${mode} trades from ${source}? This leaves the backtest unchanged.`)) return;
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
        tradesCsv: usedCsv,
        ...(saveAs === "forward" ? { source, mode } : {}),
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
      <fieldset className="panel min-w-0 space-y-4" disabled={pending} onChange={() => setM(null)}>
        <h2 className="panel-title">Trade list</h2>
        <label className="field">
          Trades, one per line
          <textarea
            className="input num text-[14px]"
            rows={10}
            value={csv}
            onChange={(e) => { setCsv(e.target.value); setM(null); }}
            placeholder={"2025-01-02,1250\n2025-01-03,-480\n2025-01-03 14:35,310"}
          />
          <span className="hint font-normal">
            Each line is date,pnl. The date is YYYY-MM-DD with an optional time. P&amp;L is after commission and slippage, at the size you trade.
            Comma, semicolon or tab separated; a header line is skipped.
          </span>
        </label>
        <label className="field">
          Load a normalized CSV
          <input type="file" accept=".csv,.tsv,.txt" className="text-dim file:mr-3 file:cursor-pointer file:text-text"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 2_000_000) return setErr("Choose a file under 2 MB.");
              try { setCsv(await file.text()); setM(null); setErr(null); }
              catch { setErr("Could not open this file."); }
            }} />
          <span className="hint">Use closed trades in one currency and a consistent size. Convert raw fills to date and net P&amp;L first.</span>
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
      </fieldset>

      {err && !m && <ErrorNote>{err}</ErrorNote>}

      {m && (
        <section className="panel space-y-5">
          {m.rejected_lines > 0 && (
            <p className="text-[14.5px] text-caution">
              {m.rejected_lines} line(s) were skipped: not a date and a number, or a figure like 1,250 that could mean 1250 or 1.25. First one: <code>{m.rejected_examples[0]}</code>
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
              <Kpi label="Max drawdown" value={pct(m.max_drawdown_pct, 2)} note={cash(currencyFor(strategies.find(s => s.id === saveTo)?.market ?? ""), m.max_drawdown_usd)} />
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
          {m.days < 30 && (
            <p className="text-[15px] font-medium text-caution">
              Only {m.days} {m.days === 1 ? "day" : "days"} of results. Sharpe and deflated Sharpe mean very little on so few, even when they clear your gate.
            </p>
          )}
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
          {chart && <details><summary className="cursor-pointer font-medium">Performance charts · 20-day window</summary>
            <div className="mt-4"><Diagnostics data={chart} currency={currencyFor(strategies.find(s => s.id === saveTo)?.market ?? "")} /></div>
          </details>}
          {err && <ErrorNote>{err}</ErrorNote>}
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
                    <option value="forward">Forward, replace trade list</option>
                  </select>
                </label>
                {saveAs === "forward" && <>
                  <label className="field">Record type
                    <select className="input" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setSaved(null); }}>
                      <option value="paper">Paper</option><option value="live">Live export</option>
                    </select>
                  </label>
                  <label className="field">Export source
                    <select className="input" value={source} onChange={(e) => { setSource(e.target.value as typeof source); setSaved(null); }}>
                      {SOURCES.map((s) => <option key={s}>{s}</option>)}
                    </select>
                  </label>
                  <p className="hint basis-full">Upload the full history for one strategy and account. Remove invalid lines before saving. One date,pnl header is allowed. The source is a label for your records.</p>
                </>}
                <button className="btn-primary" type="button" onClick={save} disabled={pending || !saveTo}>
                  {pending ? "Saving" : "Save to strategy"}
                </button>
                {saved && <><Saved>{saved}</Saved><Link className="btn" href="/app/prop">Open Prop desk</Link></>}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
