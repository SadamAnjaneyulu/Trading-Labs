"use client";

import { useState, useTransition } from "react";
import { runCostStress, runPbo, runRealityCheck, runWalkForward, saveRobustness } from "@/app/actions";
import type { EngineMetrics, PboResult, RealityCheck } from "@/lib/engine";
import { num, pct, pct01, pf } from "@/lib/format";
import { useOutput } from "./Output";
import { ErrorNote, Kpi } from "./ui";

function Section({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <section className="panel space-y-4">
      <div>
        <h2 className="panel-title mb-1">{title}</h2>
        <p className="max-w-3xl text-[15px] leading-relaxed text-dim">{intro}</p>
      </div>
      {children}
    </section>
  );
}

const MATRIX_HINT = "One row per period (for example per day), one column per parameter combination, same rows for every column. An optional first column of dates is ignored.";

/** Saving runs the test again on the server, so the strategy never receives a number from the browser. */
function SaveCheck({ strategies, label, pending, onSave }: { strategies: { id: string; name: string }[]; label: string; pending: boolean; onSave: (id: string) => Promise<string> }) {
  const [id, setId] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, start] = useTransition();
  if (!strategies.length) return null;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="field">
        {label}
        <select className="input" value={id} onChange={(e) => { setId(e.target.value); setNote(null); }}>
          <option value="">Choose a strategy</option>
          {strategies.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <button className="btn" type="button" disabled={!id || pending || busy} onClick={() => start(async () => setNote(await onSave(id)))}>
        {busy ? "Saving" : "Save to strategy"}
      </button>
      {note && <span className="text-[14.5px] text-dim" role="status">{note}</span>}
    </div>
  );
}

export function ValidateClient({ strategies, all }: { strategies: { id: string; name: string }[]; all: { id: string; name: string }[] }) {
  const { log } = useOutput();
  const [pending, start] = useTransition();

  // search matrix (shared by PBO and Reality Check)
  const [matrix, setMatrix] = useState("");
  const [blocks, setBlocks] = useState("16");
  const [boot, setBoot] = useState("2000");
  const [meanBlock, setMeanBlock] = useState("5");
  const [ppy, setPpy] = useState("252");
  // Each result keeps the inputs that produced it, so saving records the number on screen even if a box changed since.
  const [pbo, setPbo] = useState<(PboResult & { sent: Parameters<typeof runPbo>[0] }) | null>(null);
  const [rc, setRc] = useState<(RealityCheck & { sent: Parameters<typeof runRealityCheck>[0] }) | null>(null);
  const [mErr, setMErr] = useState<string | null>(null);

  // walk forward
  const [folds, setFolds] = useState("");
  const [wf, setWf] = useState<{ wfe: number | null; mean_is_annual: number; mean_oos_annual: number; oos_positive_folds: number; folds: number } | null>(null);
  const [wErr, setWErr] = useState<string | null>(null);

  // cost stress
  const [sid, setSid] = useState(strategies[0]?.id ?? "");
  const [cap, setCap] = useState("100000");
  const [costs, setCosts] = useState("0, 2, 5, 10");
  const [cDpy, setCDpy] = useState<252 | 365>(252);
  const [cs, setCs] = useState<(Partial<EngineMetrics> & { extra_cost_per_trade: number })[] | null>(null);
  const [cErr, setCErr] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      <Section
        title="Probability of Backtest Overfitting"
        intro="Combinatorially symmetric cross validation (Bailey, Borwein, Lopez de Prado and Zhu). The history is cut into blocks; for every half used in sample, the best combination is found and ranked out of sample. PBO is how often that winner lands in the bottom half out of sample. Near 0.5 means picking the best backtest is no better than picking at random."
      >
        <label className="field">
          {MATRIX_HINT}
          <textarea className="input num h-40 text-[14px]" value={matrix} onChange={(e) => { setMatrix(e.target.value); setPbo(null); setRc(null); }} placeholder={"2025-01-02,0.0012,-0.0004,0.0021\n2025-01-03,-0.0008,0.0011,-0.0002"} />
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="field">
            Blocks (even)
            <select className="input" value={blocks} onChange={(e) => setBlocks(e.target.value)}>
              {[8, 10, 12, 14, 16].map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
          <button
            className="btn-primary"
            type="button"
            disabled={pending || !matrix.trim()}
            onClick={() =>
              start(async () => {
                setMErr(null);
                const sent = { csv: matrix, n_blocks: Number(blocks) };
                const r = await runPbo(sent);
                if (!r.ok) return setMErr(r.error);
                setPbo({ ...r.data, sent });
                log(`PBO: ${num(r.data.pbo, 3)} over ${r.data.n_splits} splits, ${r.data.n_strategies} combinations`);
              })
            }
          >
            Compute PBO
          </button>
        </div>
        {pbo && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="PBO" value={num(pbo.pbo, 3)} accent />
            <Kpi label="Median out of sample rank of the winner" value={pct01(pbo.median_oos_rank, 0)} note="100% = best" />
            <Kpi label="Winner loses out of sample" value={pct01(pbo.prob_oos_loss)} />
            <Kpi label="Splits and combinations" value={`${pbo.n_splits} / ${pbo.n_strategies}`} />
          </div>
        )}
        {pbo && (
          <SaveCheck
            strategies={all}
            label="Record this PBO on"
            pending={pending}
            onSave={async (strategyId) => {
              const r = await saveRobustness({ strategyId, test: "pbo", ...pbo.sent });
              return r.ok ? `Saved PBO ${num(r.data.value, 3)} to ${r.data.name}.` : r.error;
            }}
          />
        )}
        <h3 className="pt-2 text-[15px] font-semibold">White&apos;s Reality Check on the same search</h3>
        <p className="max-w-3xl text-[15px] leading-relaxed text-dim">
          Tests whether the best combination beats zero after accounting for every combination searched. Each column is demeaned so all have
          zero true return, then whole rows are resampled in stationary bootstrap blocks to keep the dependence between days and between
          combinations.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="field">
            Bootstrap samples
            <input className="input num" value={boot} onChange={(e) => setBoot(e.target.value)} />
          </label>
          <label className="field">
            Mean block length
            <input className="input num" value={meanBlock} onChange={(e) => setMeanBlock(e.target.value)} />
          </label>
          <label className="field">
            Periods per year
            <input className="input num" value={ppy} onChange={(e) => setPpy(e.target.value)} />
          </label>
          <button
            className="btn-primary"
            type="button"
            disabled={pending || !matrix.trim()}
            onClick={() =>
              start(async () => {
                setMErr(null);
                const sent = { csv: matrix, n_boot: Number(boot), mean_block: Number(meanBlock), periods_per_year: Number(ppy) };
                const r = await runRealityCheck(sent);
                if (!r.ok) return setMErr(r.error);
                setRc({ ...r.data, sent });
                log(`Reality Check: p = ${num(r.data.p_value, 4)}, best Sharpe ${num(r.data.max_sharpe_annual)} vs null 95th ${num(r.data.null_best_sharpe_p95)}`);
              })
            }
          >
            Run Reality Check
          </button>
        </div>
        {rc && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <Kpi label="p-value" value={num(rc.p_value, 4)} accent />
            <Kpi label="Best combination" value={`#${rc.best_index + 1}`} note={`its Sharpe ${num(rc.best_sharpe_annual)}`} />
            <Kpi label="Highest Sharpe found" value={num(rc.max_sharpe_annual)} />
            <Kpi label="Noise best Sharpe, median" value={num(rc.null_best_sharpe_p50)} />
            <Kpi label="Noise best Sharpe, 95th" value={num(rc.null_best_sharpe_p95)} />
            <Kpi label="Percentile vs noise" value={pct(rc.sharpe_percentile)} />
          </div>
        )}
        {rc && (
          <SaveCheck
            strategies={all}
            label="Record the noise percentile on"
            pending={pending}
            onSave={async (strategyId) => {
              const r = await saveRobustness({ strategyId, test: "reality_check", ...rc.sent });
              return r.ok ? `Saved null percentile ${pct(r.data.value)} to ${r.data.name}.` : r.error;
            }}
          />
        )}
        {mErr && <ErrorNote>{mErr}</ErrorNote>}
      </Section>

      <Section
        title="Walk forward efficiency"
        intro="The average annualised out of sample return divided by the average annualised in sample return, across your folds. Each fold is annualised by its own days, so windows of different length compare. It is undefined when the in sample average is not positive."
      >
        <label className="field">
          One fold per line: in sample return, in sample days, out of sample return, out of sample days. Returns as decimals (0.12 = 12%).
          <textarea className="input num h-28 text-[14px]" value={folds} onChange={(e) => setFolds(e.target.value)} placeholder={"0.18,504,0.05,126\n0.22,504,0.09,126"} />
        </label>
        <button
          className="btn-primary"
          type="button"
          disabled={pending || !folds.trim()}
          onClick={() =>
            start(async () => {
              setWErr(null);
              const parsed = folds
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean)
                .map((l) => l.split(/[,;\t]/).map(Number));
              if (parsed.some((p) => p.length < 4 || p.some((x) => !Number.isFinite(x)))) return setWErr("Every line needs four numbers.");
              const r = await runWalkForward({ folds: parsed.map(([a, b, c, d]) => ({ is_return: a, is_days: Math.round(b), oos_return: c, oos_days: Math.round(d) })) });
              if (!r.ok) return setWErr(r.error);
              setWf(r.data);
              log(`Walk forward: WFE ${num(r.data.wfe)} over ${r.data.folds} folds`);
            })
          }
        >
          Compute
        </button>
        {wf && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Walk forward efficiency" value={num(wf.wfe)} accent />
            <Kpi label="Mean in sample, annual" value={pct01(wf.mean_is_annual)} />
            <Kpi label="Mean out of sample, annual" value={pct01(wf.mean_oos_annual)} />
            <Kpi label="Folds positive out of sample" value={`${wf.oos_positive_folds} of ${wf.folds}`} />
          </div>
        )}
        {wErr && <ErrorNote>{wErr}</ErrorNote>}
      </Section>

      <Section
        title="Cost and slippage stress"
        intro="Recomputes the desk metrics after charging an extra cost on every trade of a stored trade list. An edge that disappears after a small extra cost is a different thing from one that holds."
      >
        {strategies.length === 0 ? (
          <p className="text-dim">No strategy has a stored trade list yet. Save one in Import trades.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="field">
                Strategy
                <select className="input" value={sid} onChange={(e) => setSid(e.target.value)}>
                  {strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Starting capital
                <input className="input num" value={cap} onChange={(e) => setCap(e.target.value)} />
              </label>
              <label className="field">
                Calendar
                <select className="input" value={cDpy} onChange={(e) => setCDpy(Number(e.target.value) as 252 | 365)}>
                  <option value={252}>252 days, exchanges</option>
                  <option value={365}>365 days, crypto</option>
                </select>
              </label>
              <label className="field">
                Extra cost per trade, in account currency
                <input className="input num" value={costs} onChange={(e) => setCosts(e.target.value)} />
              </label>
              <button
                className="btn-primary"
                type="button"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    setCErr(null);
                    const extra = costs.split(/[,\s]+/).filter(Boolean).map(Number);
                    if (!extra.length || extra.some((x) => !Number.isFinite(x))) return setCErr("List the extra costs as numbers, separated by commas.");
                    const r = await runCostStress({ strategyId: sid, capital: Number(cap), extra_costs: extra, days_per_year: cDpy });
                    if (!r.ok) return setCErr(r.error);
                    setCs(r.data.rows);
                    log(`Cost stress: ${r.data.rows.map((x) => `+${x.extra_cost_per_trade} PF ${pf(x.profit_factor, x.profit_factor_infinite)}`).join(", ")}`);
                  })
                }
              >
                Run stress
              </button>
            </div>
            {cs && (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="text-right">Extra cost per trade</th>
                      <th className="text-right">Trades</th>
                      <th className="text-right">Win rate</th>
                      <th className="text-right">Profit factor</th>
                      <th className="text-right">Sharpe</th>
                      <th className="text-right">Return</th>
                      <th className="text-right">Max DD</th>
                      <th className="text-right">Trades/day</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cs.map((x) => (
                      <tr key={x.extra_cost_per_trade}>
                        <td className="num">{x.extra_cost_per_trade}</td>
                        <td className="num">{x.total_trades}</td>
                        <td className="num">{pct(x.win_rate)}</td>
                        <td className="num">{pf(x.profit_factor, x.profit_factor_infinite)}</td>
                        <td className="num">{num(x.sharpe)}</td>
                        <td className="num">{pct(x.return_pct)}</td>
                        <td className="num">{pct(x.max_drawdown_pct)}</td>
                        <td className="num">{num(x.trades_per_day)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        {cErr && <ErrorNote>{cErr}</ErrorNote>}
      </Section>
    </div>
  );
}
