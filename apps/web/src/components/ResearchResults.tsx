import Link from "next/link";
import { ParameterPlot, LinePlot } from "./Plots";
import { leadText } from "@/lib/research/format";
import { UniverseCard } from "./UniverseCard";
import type { UniverseView } from "@/lib/research/universeTypes";
import { EquityCharts } from "./ResultCharts";
import type { BulkResult, BacktestExecution, BacktestMetrics, BacktestResult, DeepStats, ScoreResult, ScoreSegment, Seven, SeriesStatsResult, RelationshipResult, DayStats, TimeProfileResult, ValidateResult, MlResult, MarketFit } from "@/lib/engine";
import { alphaNote, num, pct, pf } from "@/lib/format";
import { BacktestRunTable, cell, LABELS, paramLayout, stop, target, TEMPLATE_NAMES } from "./BacktestRunTable";
import type { FundedRun } from "@/lib/engine";
import { fundedRows } from "@/lib/research/format";
import { ChecksCard, type ChecksView } from "./ChecksCard";
import { CarryOn } from "./CarryOn";
import { carryOn, examReady } from "@/lib/checks";
import { withinDay } from "@/lib/research/lookahead";
import type { FutureTest } from "@/lib/codeRunner";
import { ConditionCard, type ConditionResult } from "./ConditionCard";

type P = Record<string, string | number | boolean>;

const SEVEN_HEADS = ["Total trades", "Win rate", "Profit factor", "Sharpe", "Return", "Max drawdown", "Trades per day"];

function SevenCells({ m }: { m: Seven | null | undefined }) {
  if (!m || !m.total_trades)
    return (
      <>
        <td className="num">0</td>
        {SEVEN_HEADS.slice(1).map((h) => <td key={h} className="num text-mute">n/a</td>)}
      </>
    );
  return (
    <>
      <td className="num">{m.total_trades}</td>
      <td className="num">{pct(m.win_rate)}</td>
      <td className="num">{pf(m.profit_factor, m.profit_factor_infinite)}</td>
      <td className="num">{num(m.sharpe)}</td>
      <td className="num">{pct(m.return_pct, 2)}</td>
      <td className="num">{pct(m.max_drawdown_pct, 2)}</td>
      <td className="num">{num(m.trades_per_day)}</td>
    </>
  );
}

function MarketCells({ f }: { f?: MarketFit | null }) {
  return <>
    <td className="num" title={alphaNote(f)}>{pct(f?.alpha_pct)}{f?.alpha_t != null && <span className="text-mute"> ({num(f.alpha_t, 1)})</span>}</td>
    <td className="num">{num(f?.beta)}</td>
  </>;
}

function ExecutionLine({ ex }: { ex: BacktestExecution }) {
  return (
    <>
      Execution: {ex.contracts} contract(s), point value {ex.point_value}, cost {ex.cost_per_contract} per contract round trip, slippage {ex.slippage_points} points per side, {ex.fee_pct ? `exchange fee ${ex.fee_pct}% per fill, ` : ""}{ex.funding_excluded ? "perpetual funding not charged, " : ""}both hit in one bar: {ex.intrabar.replace("_", " ")}, capital {ex.capital.toLocaleString("en-US")}.
    </>
  );
}

function OosBadge({ looks }: { looks: number | null | undefined }) {
  if (looks === null || looks === undefined) return null;
  return looks > 0 ? (
    <p className="mb-2 rounded-[var(--r-ctl)] border border-loss/40 bg-loss/10 px-3 py-2 text-label text-loss">
      Contaminated out of sample: this window on this series was looked at {looks} time{looks === 1 ? "" : "s"} before, so it is no longer independent evidence.
    </p>
  ) : (
    <p className="mb-2 text-label text-dim">First look at this out of sample window. It stays independent only if nothing is chosen or changed because of it.</p>
  );
}

function ParamCells({ x, l }: { x: { params: P }; l: ReturnType<typeof paramLayout> }) {
  return (
    <>
      {l.cols.map((k) => <td key={k}>{cell(k, x.params)}</td>)}
      {l.stopVaries && <td>{stop(x.params)}</td>}
      {l.targetVaries && <td>{target(x.params)}</td>}
    </>
  );
}

function ParamHeads({ l }: { l: ReturnType<typeof paramLayout> }) {
  return (
    <>
      {l.cols.map((k) => <th key={k}>{LABELS[k] ?? k}</th>)}
      {l.stopVaries && <th>Stop</th>}
      {l.targetVaries && <th>Target</th>}
    </>
  );
}

/** In sample and out of sample metrics for every combination, with the overfitting checks above the table. */
export function ValidationCard({ r }: { r: ValidateResult & { oos_looks_before?: number } }) {
  const l = paramLayout(r.rows);
  const nParams = l.cols.length + (l.stopVaries ? 1 : 0) + (l.targetVaries ? 1 : 0);
  const pbo = "pbo" in r.pbo ? r.pbo : null;
  const wf = r.walk_forward;
  const costs = r.rows[0]?.cost_stress?.map((c) => c.extra_cost_per_trade) ?? [];
  return (
    <div className="mt-3">
      <p className="hint mb-2">
        {TEMPLATE_NAMES[r.template] ?? r.template}: {r.combinations} combination{r.combinations === 1 ? "" : "s"}. In sample {r.in_sample.first} to {r.in_sample.last} ({r.in_sample.sessions} sessions), out of sample {r.out_of_sample.first} to {r.out_of_sample.last} ({r.out_of_sample.sessions} sessions).
        {l.fixed.length ? ` Fixed: ${l.fixed.join(", ")}.` : ""} <ExecutionLine ex={r.execution} />
      </p>
      <OosBadge looks={r.oos_looks_before} />
      <ParameterPlot rows={r.rows.map(x => ({ params: x.params, score: x.in_sample.sharpe }))} />
      {wf?.folds?.length ? <LinePlot title="Walk-forward test return (%)" labels={wf.folds.map(f => f.test[1])} values={wf.folds.map(f => f.test_metrics?.return_pct ?? null)} hint="Each point is a held-out fold. Check whether one period explains most of the gains." /> : null}
      <div className="mb-3 grid gap-2 text-label sm:grid-cols-3">
        <div className="rounded-[var(--r-ctl)] border border-line bg-panel px-3 py-2">
          <div className="text-mute">Probability of overfitting (PBO)</div>
          <div className="num text-body">{pbo ? pct(pbo.pbo * 100) : "Skipped"}</div>
          <div className="hint">{pbo ? `${pbo.n_splits} splits of the in sample returns` : "skipped" in r.pbo ? r.pbo.skipped : ""}</div>
        </div>
        <div className="rounded-[var(--r-ctl)] border border-line bg-panel px-3 py-2">
          <div className="text-mute">Best annual Sharpe from noise alone</div>
          <div className="num text-body">{num(r.deflated_sharpe.null_best_sharpe_annual)}</div>
          <div className="hint">Expected top of {r.deflated_sharpe.n_trials} random tries; DSR per row below</div>
        </div>
        <div className="rounded-[var(--r-ctl)] border border-line bg-panel px-3 py-2">
          <div className="text-mute">Walk forward efficiency</div>
          <div className="num text-body">{wf ? num(wf.efficiency?.wfe) : "Not run"}</div>
          <div className="hint">{wf ? `${wf.mode}, ${wf.n_folds} folds inside in sample, ${wf.efficiency?.oos_positive_folds ?? 0} positive` : "Add walk forward settings to run it"}</div>
        </div>
      </div>
      <div className="table-scroll max-h-96 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
        <table className="table">
          <thead>
            <tr>
              <th />
              {nParams > 0 && <th colSpan={nParams} />}
              <th colSpan={9} className="text-center">In sample</th>
              <th colSpan={9} className="text-center">Out of sample</th>
              <th />
            </tr>
            <tr>
              <th>#</th>
              <ParamHeads l={l} />
              {[...SEVEN_HEADS, "Alpha a year (t)", "Beta"].map((h) => <th key={`i${h}`} className="text-right">{h}</th>)}
              {[...SEVEN_HEADS, "Alpha a year (t)", "Beta"].map((h) => <th key={`o${h}`} className="text-right">{h}</th>)}
              <th className="text-right">Deflated Sharpe</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x, i) => (
              <tr key={i}>
                <td className="text-mute">{i + 1}</td>
                <ParamCells x={x} l={l} />
                <SevenCells m={x.in_sample} />
                <MarketCells f={x.market?.in_sample} />
                <SevenCells m={x.out_of_sample} />
                <MarketCells f={x.market?.out_of_sample} />
                <td className="num">{x.dsr === null ? "n/a" : pct(x.dsr * 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {wf && (
        <details className="mt-2">
          <summary className="cursor-pointer text-label text-dim">Walk forward folds ({wf.n_folds}), picked by {wf.select_by.replace("_", " ")}</summary>
          <div className="table-scroll mt-2 max-h-72 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
            <table className="table">
              <thead>
                <tr><th>Fold</th><th>Train</th><th>Test</th><th>Picked</th>{SEVEN_HEADS.map((h) => <th key={h} className="text-right">{h}</th>)}</tr>
              </thead>
              <tbody>
                {wf.folds.map((f) => (
                  <tr key={f.fold}>
                    <td>{f.fold}</td>
                    <td>{f.train[0]} to {f.train[1]}</td>
                    <td>{f.test[0]} to {f.test[1]}</td>
                    <td>{f.chosen ? l.cols.map((k) => `${LABELS[k] ?? k} ${cell(k, f.chosen as P)}`).join(", ") || "Only combination" : f.note}</td>
                    <SevenCells m={f.test_metrics} />
                  </tr>
                ))}
                <tr>
                  <td colSpan={4} className="font-medium">Stitched test periods</td>
                  <SevenCells m={wf.stitched_test} />
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      )}
      {costs.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-label text-dim">Cost stress: profit factor and Sharpe after extra cost per trade</summary>
          <div className="table-scroll mt-2 max-h-72 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th><ParamHeads l={l} />
                  {costs.map((c) => <th key={c} className="text-right">+{c}: IS PF, Sharpe</th>)}
                  {costs.map((c) => <th key={`o${c}`} className="text-right">+{c}: OOS PF, Sharpe</th>)}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x, i) => (
                  <tr key={i}>
                    <td className="text-mute">{i + 1}</td><ParamCells x={x} l={l} />
                    {x.cost_stress?.map((c) => <td key={c.extra_cost_per_trade} className="num">{pf(c.in_sample.profit_factor, c.in_sample.profit_factor_infinite)}, {num(c.in_sample.sharpe)}</td>)}
                    {x.cost_stress?.map((c) => <td key={`o${c.extra_cost_per_trade}`} className="num">{pf(c.out_of_sample.profit_factor, c.out_of_sample.profit_factor_infinite)}, {num(c.out_of_sample.sharpe)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {r.rows.some((x) => x.monte_carlo?.runs) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-label text-dim">Monte Carlo on in sample trades ({r.rows[0].monte_carlo?.runs} runs)</summary>
          <div className="table-scroll mt-2 max-h-72 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th><ParamHeads l={l} />
                  <th className="text-right">Actual max drawdown</th><th className="text-right">Reshuffled drawdown, median</th><th className="text-right">95th</th><th className="text-right">99th</th>
                  <th className="text-right">Losing run, 95th</th><th className="text-right">Bootstrap return, 5th</th><th className="text-right">Chance of a loss</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x, i) => {
                  const m = x.monte_carlo;
                  return (
                    <tr key={i}>
                      <td className="text-mute">{i + 1}</td><ParamCells x={x} l={l} />
                      {m?.runs ? (
                        <>
                          <td className="num">{pct(m.actual_max_drawdown_pct, 2)}</td>
                          <td className="num">{pct(m.reshuffled_max_drawdown_pct.p50, 2)}</td>
                          <td className="num">{pct(m.reshuffled_max_drawdown_pct.p95, 2)}</td>
                          <td className="num">{pct(m.reshuffled_max_drawdown_pct.p99, 2)}</td>
                          <td className="num">{num(m.reshuffled_longest_losing_run.p95, 0)}</td>
                          <td className="num">{pct(m.bootstrap_return_pct.p5, 2)}</td>
                          <td className="num">{pct(m.bootstrap_prob_loss)}</td>
                        </>
                      ) : (
                        <td colSpan={7} className="text-mute">Fewer than 2 in sample trades</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {r.regimes && "rule" in r.regimes && (
        <details className="mt-2">
          <summary className="cursor-pointer text-label text-dim">Regimes: {r.regimes.lookback_sessions} session lookback, volatility terciles and trend</summary>
          <div className="table-scroll mt-2 max-h-72 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th><ParamHeads l={l} />
                  {["low_vol", "mid_vol", "high_vol", "trend_up", "trend_down"].map((g) => <th key={g} className="text-right">{g.replace("_", " ")}: trades, PF</th>)}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x, i) => (
                  <tr key={i}>
                    <td className="text-mute">{i + 1}</td><ParamCells x={x} l={l} />
                    {["low_vol", "mid_vol", "high_vol", "trend_up", "trend_down"].map((g) => {
                      const c = x.regimes?.in_sample[g];
                      return <td key={g} className="num">{c ? `${c.total_trades}, ${pf(c.profit_factor, c.profit_factor_infinite)}` : "0"}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint mt-1">In sample trades only. A regime is known before each session opens, from earlier closes.</p>
        </details>
      )}
    </div>
  );
}

/** Mean return per time bucket as a bar chart, flagged buckets in white, with the full table below. */
export function TimeProfileCard({ r }: { r: TimeProfileResult & { oos_looks_before?: number | null } }) {
  const vals = r.buckets.map((b) => b.in_sample.mean_bps ?? 0);
  const max = Math.max(1e-9, ...vals.map(Math.abs));
  const w = 640, h = 160, mid = h / 2, bw = w / Math.max(1, vals.length);
  return (
    <div className="mt-3">
      <p className="hint mb-2">
        {r.group === "time_of_day" ? `${r.bucket_minutes} minute buckets` : "Weekdays"} in {r.tz}, {r.return_kind === "bar" ? "bar returns (gaps left out)" : "close to close returns"}, {r.sessions} sessions {r.first_session} to {r.last_session}. {r.tests} buckets tested at a false discovery rate of {r.fdr_alpha}: {r.flagged_in_sample} flagged
        {r.is_end ? `, ${r.flagged_and_held_out_of_sample} kept the same sign after ${r.is_end}` : ""}.
      </p>
      {r.is_end && <OosBadge looks={r.oos_looks_before} />}
      <div className="overflow-x-auto rounded-[var(--r-ctl)] border border-line bg-panel p-3">
        <svg viewBox={`0 0 ${w} ${h}`} className="h-40 w-full min-w-[480px]" role="img" aria-label="Mean return per bucket, in sample">
          <line x1={0} x2={w} y1={mid} y2={mid} stroke="var(--color-line)" />
          {vals.map((v, i) => {
            const bh = (Math.abs(v) / max) * (mid - 6);
            const b = r.buckets[i];
            return (
              <rect key={b.bucket} x={i * bw + bw * 0.1} width={bw * 0.8} y={v >= 0 ? mid - bh : mid} height={Math.max(bh, 0.5)}
                fill={b.flagged ? "var(--color-accent)" : v >= 0 ? "var(--color-dim)" : "var(--color-mute)"} opacity={b.small_sample ? 0.4 : 1}>
                <title>{`${b.bucket}: ${num(v)} bps, t ${num(b.in_sample.t_stat)}, q ${num(b.in_sample.q_value, 3)}`}</title>
              </rect>
            );
          })}
        </svg>
        <p className="hint">In sample mean in basis points per bucket. White bars pass the false discovery rate; faded bars have fewer than 30 sessions.</p>
      </div>
      <div className="mt-3 grid gap-4">
        <LinePlot title="Mean return added up through the period (bps)" labels={r.buckets.map((b) => b.bucket)}
          values={vals.reduce<number[]>((a, v) => [...a, v + (a.at(-1) ?? 0)], [])} hint="A steady slope marks a stretch that leaned one way. Picked by eye, it is not a test." />
        <LinePlot title="t stat per bucket" labels={r.buckets.map((b) => b.bucket)} values={r.buckets.map((b) => b.in_sample.t_stat ?? null)}
          hint={`With ${r.tests} buckets, a few will pass 2 by chance alone.`} />
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-label text-dim">Every bucket ({r.buckets.length})</summary>
        <div className="table-scroll mt-2 max-h-80 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
          <table className="table">
            <thead>
              <tr>
                <th>Bucket</th><th className="text-right">Sessions</th><th className="text-right">Mean (bps)</th><th className="text-right">t stat</th>
                <th className="text-right">q value</th><th className="text-right">Up share</th>
                {r.is_end && <><th className="text-right">OOS mean (bps)</th><th className="text-right">OOS t stat</th><th>Held</th></>}
              </tr>
            </thead>
            <tbody>
              {r.buckets.map((b) => (
                <tr key={b.bucket} className={b.flagged ? "text-accent" : undefined}>
                  <td>{b.bucket}</td>
                  <td className="num">{b.in_sample.n}</td>
                  <td className="num">{num(b.in_sample.mean_bps)}</td>
                  <td className="num">{num(b.in_sample.t_stat)}</td>
                  <td className="num">{num(b.in_sample.q_value, 3)}</td>
                  <td className="num">{pct(b.in_sample.hit_rate)}</td>
                  {r.is_end && (
                    <>
                      <td className="num">{num(b.out_of_sample?.mean_bps)}</td>
                      <td className="num">{num(b.out_of_sample?.t_stat)}</td>
                      <td>{b.flagged ? (b.held_out_of_sample ? "Yes" : "No") : ""}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function ScoreTable({ r }: { r: ScoreResult }) {
  const segs: [string, ScoreSegment | undefined][] = [["All trades", r.all], ["In sample", r.in_sample], ["Out of sample", r.out_of_sample]];
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th />{SEVEN_HEADS.map((h) => <th key={h} className="text-right">{h}</th>)}<th className="text-right">Deflated Sharpe</th></tr>
        </thead>
        <tbody>
          {segs.filter(([, s]) => s).map(([name, s]) => (
            <tr key={name}>
              <td>{name}</td>
              <SevenCells m={s} />
              <td className="num">{s?.dsr === undefined || s?.dsr === null ? "n/a" : pct(s.dsr * 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type CodeRunData = {
  kind: "code_run"; code: string; market: string; symbol: string; timeframe: string; bars: number; first: string; last: string;
  execution: BacktestExecution; trades: number; score: ScoreResult | null; oos_looks_before?: number | null;
};

/** Result of AI written strategy code: the metrics, the settings used and the code itself. */
export function CodeRunCard({ r }: { r: CodeRunData }) {
  return (
    <div className="mt-3">
      <p className="text-label font-semibold text-caution">AI written code. It passed the code check, which catches common look ahead, not every bug. Read the code before you trust the numbers.</p>
      <p className="hint mb-2">
        {r.market}/{r.symbol} {r.timeframe}, {r.bars.toLocaleString("en-US")} bars, {r.first.slice(0, 10)} to {r.last.slice(0, 10)}. <ExecutionLine ex={r.execution} />
      </p>
      <OosBadge looks={r.oos_looks_before} />
      {r.score ? <ScoreTable r={r.score} /> : <p className="hint">The code produced no trades.</p>}
      <details className="mt-2">
        <summary className="cursor-pointer text-label text-dim">Show the code</summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-[var(--r-pane)] border border-line bg-raise p-3 text-label">{r.code}</pre>
      </details>
    </div>
  );
}

type Cut = { cut: string; compared_full: number; only_in_full: number; only_in_cut: number; examples: string[]; error?: string };
type Issue = { line: number | null; message: string };
export type CodeCheckData = {
  passed: boolean; code_sha256?: string | null; run_error: string | null;
  static: { errors: Issue[]; warnings: Issue[]; params: Record<string, unknown> | null };
  smoke: { bars: number; trades: number } | null;
  lookahead: Cut[];
  within_day?: FutureTest;
  more?: { params: Record<string, unknown>; trades: number; lookahead: Cut[]; within_day?: FutureTest; run_error: string | null }[];
};

/** Result of check_strategy_code: blocking errors, warnings, the smoke run and each look ahead cut. */
export function CodeCheckCard({ r }: { r: CodeCheckData }) {
  const line = (i: Issue) => `${i.line ? `Line ${i.line}: ` : ""}${i.message}`;
  return (
    <div className="mt-3 space-y-1 text-label">
      <p className={`font-semibold ${r.passed ? "text-gain" : "text-loss"}`}>
        {r.passed ? "Code check passed. This exact code may now be run." : "Code check failed. The run is refused until the code passes."}
      </p>
      {r.static.errors.map((e, i) => <p key={`e${i}`} className="text-caution">{line(e)}</p>)}
      {r.static.warnings.map((w, i) => <p key={`w${i}`} className="text-dim">Warning. {line(w)}</p>)}
      {r.run_error && <p className="text-caution">{r.run_error}</p>}
      {r.smoke && <p className="hint">Smoke run: {r.smoke.bars.toLocaleString("en-US")} bars, {r.smoke.trades} trades.</p>}
      {(r.more ?? []).filter((m) => m.run_error).map((m, i) => <p key={`m${i}`} className="text-loss">With {JSON.stringify(m.params)}: {m.run_error}</p>)}
      {[...r.lookahead.map((c) => ({ c, at: "" })), ...(r.more ?? []).flatMap((m) => m.lookahead.map((c) => ({ c, at: ` with ${JSON.stringify(m.params)}` })))].map(({ c, at }) => (
        <p key={c.cut + at} className={c.error || c.only_in_full || c.only_in_cut ? "text-loss" : "hint"}>
          Look ahead test{at}, cut before {c.cut}:{" "}
          {c.error ? `failed on the cut data (${c.error})` : c.only_in_full || c.only_in_cut
            ? `${c.only_in_full + c.only_in_cut} trades differ out of ${c.compared_full}. The code reads bars it could not have seen.`
            : `${c.compared_full} trades before the cut are identical.`}
        </p>
      ))}
      {[...(r.within_day ? [{ f: r.within_day, trades: r.smoke?.trades ?? 0, at: "" }] : []), ...(r.more ?? []).flatMap((m) => (m.within_day ? [{ f: m.within_day, trades: m.trades, at: `With ${JSON.stringify(m.params)}. ` }] : []))].map(({ f, trades, at }) => {
        const v = withinDay(f, trades);
        return <p key={at} className={v.ok ? "hint" : "text-loss"}>{at}{v.text}</p>;
      })}
      {r.code_sha256 && <p className="hint">Code fingerprint {r.code_sha256.slice(0, 12)}</p>}
    </div>
  );
}

/** Picks the right view for a tool's result inside a chat message. */
const fmtPct = (v: number | null) => (v == null ? "n/a" : `${v.toFixed(1)}%`);
const fmtIc = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));

/** ML run: how well each model setting predicted out of fold, then the usual validation table. */
export function MlCard({ r }: { r: MlResult & { oos_looks_before?: number; prior_trials?: number } }) {
  return (
    <div className="mt-3">
      <p className="hint mb-2">
        {r.model} model, {r.mode} mode. Prediction quality out of fold (hit rate: share of calls on the right side; information coefficient: rank correlation of prediction and outcome, 0 means no skill).
        {r.prior_trials ? ` ${r.prior_trials} earlier ML combinations on this series are counted in the deflated Sharpe.` : ""}
      </p>
      <div className="table-scroll mb-3 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
        <table className="table">
          <thead>
            <tr><th>Model setting</th><th className="text-right">Hit rate IS</th><th className="text-right">Hit rate OOS</th><th className="text-right">IC IS</th><th className="text-right">IC OOS</th></tr>
          </thead>
          <tbody>
            {r.models.map((m, i) => (
              <tr key={i}>
                <td>{Object.entries(m.model_settings).map(([k, v]) => `${k} ${v}`).join(", ")}{m.intraday_label ? ", intraday" : ""}</td>
                <td className="num">{fmtPct(m.diagnostics.in_sample.hit_rate)}</td>
                <td className="num">{fmtPct(m.diagnostics.out_of_sample.hit_rate)}</td>
                <td className="num">{fmtIc(m.diagnostics.in_sample.information_coefficient)}</td>
                <td className="num">{fmtIc(m.diagnostics.out_of_sample.information_coefficient)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ValidationCard r={{ ...r, template: `ML ${r.model} (${r.mode})` }} />
    </div>
  );
}

type RunTradesData = {
  kind: "run_trades"; label: string; combination: number; params: P; in_sample_to: string | null;
  metrics: BacktestMetrics; deep: DeepStats; total: number;
  curve?: { exit_ts: string; pnl: number }[]; capital?: number; all?: number;
};

function StatGrid({ items }: { items: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-label sm:grid-cols-3">
      {items.map(([k, v, hint]) => (
        <div key={k}>
          <dt className="text-dim">{k}</dt>
          <dd className="num font-semibold">{v}</dd>
          {hint && <dd className="hint">{hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** One combination: the seven desk metrics first, then the deeper statistics. */
export function DeepStatsCard({ r }: { r: RunTradesData }) {
  const d = r.deep;
  return (
    <div className="mt-3">
      <p className="hint mb-2">
        {r.label}, combination {r.combination}: {Object.entries(r.params).map(([k, v]) => `${k} ${v}`).join(", ")}
        {r.in_sample_to ? `. In sample only, to ${r.in_sample_to}.` : "."}
      </p>
      <div className="table-scroll mb-3 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
        <table className="table">
          <thead><tr>{SEVEN_HEADS.map((h) => <th key={h} className="text-right">{h}</th>)}</tr></thead>
          <tbody><tr><SevenCells m={r.metrics as Seven} /></tr></tbody>
        </table>
      </div>
      <EquityCharts trades={r.curve} total={r.all} capital={r.capital ?? 0} />
      {d.trades ? (
        <details open className="rounded-[var(--r-ctl)] border border-line bg-panel p-3">
          <summary className="mb-2 cursor-pointer text-label font-semibold">Deeper stats</summary>
          <StatGrid
            items={[
              ["Sortino", num(d.sortino), "downside only Sharpe, same days"],
              ["Daily skew", num(d.daily_skew), "below 0: rare big losing days"],
              ["Daily excess kurtosis", num(d.daily_excess_kurtosis), "above 0: fat tails"],
              ["Trade skew", num(d.trade_skew)],
              ["Trade excess kurtosis", num(d.trade_excess_kurtosis)],
              ["Worst and best day", `${pct(d.worst_day_pct, 2)} / ${pct(d.best_day_pct, 2)}`],
              ["Kelly, win/loss", d.kelly_win_loss == null ? "n/a" : pct(d.kelly_win_loss * 100, 1), "of capital at risk per trade"],
              ["Kelly, continuous", d.kelly_leverage == null ? "n/a" : `${num(d.kelly_leverage, 1)}x`, "times the current size"],
              ["Alpha a year", pct(d.alpha_pct), alphaNote(d)],
              ["Beta to the instrument", num(d.beta, 3), `correlation ${num(d.correlation, 3)}, ${d.beta_sessions ?? 0} sessions`],
            ]}
          />
          <p className="hint mt-2">Kelly is full Kelly on past trades; it assumes the edge holds, so it is an upper bound, not a size.</p>
        </details>
      ) : (
        <p className="hint">No trades, so no deeper statistics.</p>
      )}
    </div>
  );
}

/** Random walk and mean reversion tests on one market. */
function RelationshipCard({ r }: { r: RelationshipResult }) {
  const [a, b] = r.pair ?? ["first", "second"];
  return (
    <div className="mt-3 space-y-3">
      <StatGrid
        items={[
          ["Correlation", num(r.corr, 3), "same bar"],
          ["Daily correlation", num(r.daily_corr, 3), `${r.days} days`],
          ["Beta", num(r.beta, 3), `${a} to ${b}`],
          ["R squared", num(r.r_squared, 3), `${r.returns.toLocaleString("en-US")} returns`],
        ]}
      />
      {r.max_lag > 0 && <LinePlot title="Correlation at each lag" labels={r.lags.map((l) => `${l.lag}`)} values={r.lags.map((l) => l.corr)} hint={`A positive lag means ${b} moved first.`} />}
      {r.years.length > 1 && <LinePlot title="Correlation by year" labels={r.years.map((y) => `${y.year}`)} values={r.years.map((y) => y.corr)} />}
      <p className="text-label text-dim">{leadText(r, a, b)}</p>
      <p className="hint">{r.first_session} to {r.last_session}. The newest days were not read. P values are adjusted for the {r.tests} lags checked.</p>
    </div>
  );
}

function DayStatsGrid({ d }: { d: DayStats }) {
  const share = (v: number | null) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);
  return (
    <StatGrid
      items={[
        ["Daily range", `${num(d.range_pct_mean ?? d.range_pct_median)}%`, `${d.range_pct_mean == null ? "" : `average. Middle day ${num(d.range_pct_median)}%, `}9 in 10 under ${num(d.range_pct_90)}%`],
        ["Daily move", `${num(d.move_pct_median_abs)}%`, `9 in 10 under ${num(d.move_pct_90_abs)}%`],
        ["Up days", share(d.up_day_share), `above the open ${share(d.open_to_close_up_share)}`],
        ["Opening gap", `${num(d.gap_pct_median_abs)}%`, `filled same day ${share(d.gap_fill_share)}`],
      ]}
    />
  );
}

export function SeriesStatsCard({ r }: { r: SeriesStatsResult }) {
  const h = r.hurst;
  const lean = h == null ? "" : h < 0.45 ? "leans mean reverting" : h > 0.55 ? "leans trending" : "close to a random walk";
  return (
    <div className="mt-3 space-y-3">
      <StatGrid
        items={[
          ["Hurst", num(h, 3), lean],
          ["Half life", r.half_life.half_life == null ? "none" : `${num(r.half_life.half_life, 1)} ${r.half_life.unit}`, `Dickey Fuller t ${num(r.half_life.t_stat)}`],
          ["Prices", r.points.toLocaleString("en-US"), r.level === "sessions" ? "one per session" : "every bar"],
        ]}
      />
      {r.days && <DayStatsGrid d={r.days} />}
      {r.variance_ratios.length > 1 && (
        <LinePlot title="Variance ratio by lag" labels={r.variance_ratios.map((v) => `q ${v.q}`)} values={r.variance_ratios.map((v) => v.ratio)} hint="A random walk sits at 1." />
      )}
      <div className="table-scroll overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel">
        <table className="table">
          <thead><tr><th>Lag q</th><th className="text-right">Variance ratio</th><th className="text-right">z</th><th className="text-right">p value</th></tr></thead>
          <tbody>
            {r.variance_ratios.map((v) => (
              <tr key={v.q}><td className="num">{v.q}</td><td className="num">{num(v.ratio, 3)}</td><td className="num">{num(v.z)}</td><td className="num">{num(v.p_value, 4)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">Variance ratio below 1 points to mean reversion, above 1 to trend. P values are per lag, not corrected for testing several.</p>
    </div>
  );
}

const COLUMN_NAMES: Record<string, string> = {
  total_trades: "Total trades", win_rate: "Win rate %", profit_factor: "Profit factor", sharpe: "Sharpe", return_pct: "Return %",
  max_drawdown_pct: "Max drawdown %", trades_per_day: "Trades per day", dsr: "Deflated Sharpe",
};
const columnName = (key: string) => key.split(".").map((k) => COLUMN_NAMES[k] ?? k.replaceAll("_", " ")).join(": ");

/** One level of nesting is flattened, so params and in sample metrics each get their own columns. */
function flatten(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).flatMap(([k, v]) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.entries(v).filter(([, x]) => typeof x !== "object").map(([k2, x]) => [`${k}.${k2}`, x])
      : typeof v === "object" ? [] : [[k, v]]));
}

/** Stored rows from the research ledger, prop sims or a bulk run, whose shapes vary by the kind of run. */
export function StoredRows({ rows }: { rows?: object[] }) {
  if (!rows?.length) return null;
  const flat = rows.slice(0, 50).map(flatten);
  const columns = [...new Set(flat.flatMap(Object.keys))];
  const cell = (v: unknown) => (v == null ? "n/a" : typeof v === "number" ? String(Number(v.toFixed(4))) : String(v));
  return (
    <div className="mt-3 max-h-96 overflow-auto rounded-[var(--r-pane)] border border-line">
      <table className="w-full text-label">
        <thead><tr>{columns.map((c) => <th key={c} className="whitespace-nowrap px-2 py-1 text-left font-semibold">{columnName(c)}</th>)}</tr></thead>
        <tbody>{flat.map((r, i) => <tr key={i} className="border-t border-line">{columns.map((c) => <td key={c} className="num whitespace-nowrap px-2 py-1">{cell(r[c])}</td>)}</tr>)}</tbody>
      </table>
      {rows.length > flat.length && <p className="px-2 py-1 text-label text-dim">First {flat.length} of {rows.length} rows.</p>}
    </div>
  );
}

export function ToolResultView({ tool, result, runId }: { tool: string; result: unknown; runId?: string }) {
  if (!result || typeof result !== "object") return null;
  if ((tool === "test_idea" || tool === "get_bulk_backtest") && (result as { kind?: string }).kind === "universe") return <UniverseCard r={result as UniverseView} />;
  if (tool === "run_backtest") return <BacktestRunTable r={result as BacktestResult} />;
  if (tool === "validate_strategy") return <ValidationCard r={result as ValidateResult} />;
  if (tool === "run_checks" || tool === "test_idea") {
    const r = result as ChecksView & { of?: string };
    const next = carryOn(r), source = r.of ?? runId;
    return <ChecksCard r={r} action={next && source ? <CarryOn runId={source} combination={r.combination} isEnd={r.in_sample.last} {...next} /> : examReady(r) && runId ? <Link href={`/app/runs/${runId}`} className="btn btn-sm mt-2">Choose its final exam</Link> : null} />;
  }
  if (tool === "time_of_day_profile") return <TimeProfileCard r={result as TimeProfileResult} />;
  if (tool === "study_condition") return <ConditionCard r={result as ConditionResult} />;
  if (tool === "check_strategy_code") return <CodeCheckCard r={result as CodeCheckData} />;
  if (tool === "run_python_strategy" && "rows" in result) {
    const g = result as (BacktestResult | ValidateResult) & { code?: string };
    return (
      <div>
        <p className="mt-3 text-label font-semibold text-caution">AI written code over a parameter grid. It passed the code check, which catches common look ahead, not every bug.</p>
        {"in_sample" in g && typeof g.in_sample === "object" ? <ValidationCard r={g as ValidateResult} /> : <BacktestRunTable r={g as BacktestResult} />}
        {g.code && (
          <details className="mt-2">
            <summary className="cursor-pointer text-label text-dim">Show the code</summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-[var(--r-pane)] border border-line bg-raise p-3 text-label">{g.code}</pre>
          </details>
        )}
      </div>
    );
  }
  if (tool === "train_ml_model") return <MlCard r={result as MlResult} />;
  if (tool === "run_python_strategy") return <CodeRunCard r={result as CodeRunData} />;
  if (tool === "get_run_trades" && (result as { kind?: string }).kind === "run_trades") return <DeepStatsCard r={result as RunTradesData} />;
  if (tool === "series_stats") return <SeriesStatsCard r={result as SeriesStatsResult} />;
  if (tool === "compare_series") return <RelationshipCard r={result as RelationshipResult} />;
  if (tool === "get_research_run") return <StoredRows rows={(result as { summary?: { rows?: object[] } }).summary?.rows} />;
  if (tool === "run_funded_lab") return <StoredRows rows={fundedRows((result as { runs?: FundedRun[] }).runs ?? [])} />;
  if (tool === "get_bulk_backtest") return <StoredRows rows={(result as Partial<BulkResult>).rows?.map(({ i, idea, ...x }) => ({ version: i + 1, idea: idea + 1, ...x }))} />;
  if (tool === "score_trades") return <div className="mt-3"><ScoreTable r={result as ScoreResult} /></div>;
  if (tool === "run_python") return <CodeOutput r={result as { code?: string; output?: string }} />;
  if ((tool === "backtest_intraday" || tool === "backtest_windows") && (result as { output?: string }).output)
    return (
      <details className="mt-2 min-w-0">
        <summary className="hint cursor-pointer">Backtest output</summary>
        <pre className="num mt-2 max-h-80 overflow-auto whitespace-pre text-label text-mute">{(result as { output: string }).output}</pre>
      </details>
    );
  return null;
}

/** The code the agent ran and what it printed, folded away under its step. */
function CodeOutput({ r }: { r: { code?: string; output?: string } }) {
  if (!r.code) return null;
  return (
    <details className="mt-2 min-w-0">
      <summary className="hint cursor-pointer">Code and output</summary>
      <pre className="num mt-2 max-h-80 overflow-auto whitespace-pre text-label">{r.code}</pre>
      {r.output ? <pre className="num mt-2 max-h-80 overflow-auto whitespace-pre text-label text-mute">{r.output}</pre> : null}
    </details>
  );
}
