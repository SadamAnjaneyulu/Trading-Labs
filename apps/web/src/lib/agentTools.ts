import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { engine, type BacktestRequest, type BacktestResult, type BarsResult, type EngineMetrics } from "@/lib/engine";
import { runPythonStrategy } from "@/lib/codeRunner";
import { withEngineSlot } from "@/lib/slots";
import type { ToolOutput, ToolRunner } from "@/lib/ai";

const scalar = z.union([z.number().finite(), z.string().max(40), z.boolean()]);
const executionArgs = z.object({
  point_value: z.number().positive(),
  contracts: z.number().positive(),
  cost_per_contract: z.number().min(0),
  slippage_points: z.number().min(0),
  intrabar: z.enum(["stop_first", "target_first", "skip"]),
  capital: z.number().positive(),
  days_per_year: z.union([z.literal(252), z.literal(365)]).optional(),
});
const dataArgs = {
  market: z.string().min(1).max(64),
  symbol: z.string().min(1).max(64),
  timeframe: z.string().min(1).max(16),
  start: z.string().max(40).optional(),
  end: z.string().max(40).optional(),
  resample_minutes: z.number().int().min(1).max(1440).optional(),
};
const codeArgs = z.object({ ...dataArgs, code: z.string().min(20).max(20_000), execution: executionArgs });
const MAX_CODE_BARS = 200_000;

export type CodeRunResult = {
  kind: "code_run"; code: string; market: string; symbol: string; timeframe: string; bars: number;
  first: string; last: string; execution: z.infer<typeof executionArgs>; metrics: EngineMetrics | null; trades: number;
};

/** Bars from the engine's column layout to the CSV the sandbox harness reads. */
export function barsToCsv(b: BarsResult): string {
  const c = b.columns;
  const cols = ["ts", "session_date", "open", "high", "low", "close", "volume"];
  const lines = [cols.join(",")];
  for (let i = 0; i < b.rows; i++) lines.push(cols.map((k) => String(c[k]?.[i] ?? "")).join(","));
  return lines.join("\n");
}

const backtestArgs = z.object({
  ...dataArgs,
  template: z.enum(["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"]),
  params: z.record(z.string(), z.union([scalar, z.array(scalar).max(500)])),
  execution: executionArgs,
});

const r2 = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const MODEL_ROWS = 25;

/** A short text version of a run for the model: the gridded parameters and the 7 metrics, at most 25 rows. */
export function summariseForModel(r: BacktestResult): string {
  const grid = Object.keys(r.rows[0]?.params ?? {}).filter((k) => new Set(r.rows.map((x) => String(x.params[k]))).size > 1);
  const lines = r.rows.slice(0, MODEL_ROWS).map((x, i) => {
    const m = x.metrics;
    const p = grid.length ? grid.map((k) => `${k}=${x.params[k]}`).join(" ") : "single";
    return `${i + 1}. ${p} | trades ${m.total_trades} win ${r2(m.win_rate)}% pf ${m.profit_factor_infinite ? "inf" : r2(m.profit_factor)} sharpe ${r2(m.sharpe)} ret ${r2(m.return_pct)}% dd ${r2(m.max_drawdown_pct)}% tpd ${r2(m.trades_per_day)} ambiguous ${x.ambiguous_bars}`;
  });
  const more = r.rows.length > MODEL_ROWS ? `\n${r.rows.length - MODEL_ROWS} more rows are in the table on the page.` : "";
  return `Ran ${r.template}: ${r.combinations} combinations on ${r.bars} bars, ${r.sessions} sessions, ${r.first_session} to ${r.last_session}.
Fixed parameters: ${JSON.stringify(Object.fromEntries(Object.entries(r.rows[0]?.params ?? {}).filter(([k]) => !grid.includes(k))))}
Execution: ${JSON.stringify(r.execution)}
${lines.join("\n")}${more}`;
}

export function makeToolRunner(userId: string): ToolRunner {
  return async (name, args): Promise<ToolOutput> => {
    if (name === "list_market_data") {
      const { series } = await engine.lakeCoverage();
      if (!series.length) return { forModel: "The data lake is empty. No market data has been loaded yet.", forUser: series };
      return {
        forModel: series.map((s) => `${s.market}/${s.symbol} ${s.timeframe}: ${s.rows} bars, ${s.first} to ${s.last}, ${s.sessions} sessions`).join("\n"),
        forUser: series,
      };
    }
    if (name === "list_instruments") {
      const rows = await db.instrument.findMany({
        where: { userId },
        select: { market: true, symbol: true, name: true, exchange: true, currency: true, timezone: true, sessionCutover: true, tickSize: true, pointValue: true, lotSize: true },
        orderBy: [{ market: "asc" }, { symbol: "asc" }],
      });
      if (!rows.length) return { forModel: "The instrument table is empty. Ask the user for point value and lot size.", forUser: rows };
      return { forModel: JSON.stringify(rows), forUser: rows };
    }
    if (name === "run_backtest") {
      const parsed = backtestArgs.safeParse(args);
      if (!parsed.success)
        throw new Error(`Invalid backtest request: ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      const req = parsed.data as BacktestRequest;
      const r = await withEngineSlot(userId, () => engine.backtest(req));
      // Research ledger: every run is recorded with its grid and every combination's metrics.
      await db.searchRun
        .create({
          data: {
            userId,
            label: `Agent: ${req.template} on ${req.symbol} ${req.timeframe}`,
            grid: req.params,
            combinations: r.combinations,
            dataset: { market: req.market, symbol: req.symbol, timeframe: req.timeframe, resample_minutes: req.resample_minutes ?? null, from: r.first_session, to: r.last_session, bars: r.bars, execution: r.execution },
            summary: { source: "agent", rows: r.rows },
          },
        })
        .catch(() => null);
      return { forModel: summariseForModel(r), forUser: r };
    }
    if (name === "run_python_strategy") {
      const parsed = codeArgs.safeParse(args);
      if (!parsed.success)
        throw new Error(`Invalid code run request: ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      const a = parsed.data;
      const bars = await withEngineSlot(userId, () =>
        engine.lakeBars({ market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: a.start, end: a.end, limit: MAX_CODE_BARS, resample_minutes: a.resample_minutes }),
      );
      if (!bars.rows) throw new Error("No bars for that market, symbol, timeframe and date range.");
      if (bars.truncated) throw new Error(`More than ${MAX_CODE_BARS.toLocaleString("en-US")} bars; narrow the dates or resample.`);
      const run = await runPythonStrategy(a.code, barsToCsv(bars), a.execution);
      const metrics = run.trades
        ? await withEngineSlot(userId, () =>
            engine.metrics({ trades_csv: run.tradesCsv, capital: a.execution.capital, days_per_year: a.execution.days_per_year ?? 252, n_trials: 1, trial_sharpe_sd_annual: 0.5 }),
          )
        : null;
      const ts = bars.columns.ts as string[];
      const result: CodeRunResult = {
        kind: "code_run", code: a.code, market: a.market, symbol: a.symbol, timeframe: a.timeframe, bars: bars.rows,
        first: ts[0], last: ts[ts.length - 1], execution: a.execution, metrics, trades: run.trades,
      };
      await db.searchRun
        .create({
          data: {
            userId,
            label: `Agent code: ${a.symbol} ${a.timeframe}`,
            grid: { code: a.code },
            combinations: 1,
            dataset: { market: a.market, symbol: a.symbol, timeframe: a.timeframe, resample_minutes: a.resample_minutes ?? null, from: result.first, to: result.last, bars: bars.rows, execution: a.execution },
            summary: { source: "agent_code", metrics: metrics ?? null, trades: run.trades },
          },
        })
        .catch(() => null);
      const m = metrics;
      return {
        forModel: m
          ? `Code ran on ${bars.rows} bars (${result.first} to ${result.last}). trades ${m.total_trades} win ${r2(m.win_rate)}% pf ${m.profit_factor_infinite ? "inf" : r2(m.profit_factor)} sharpe ${r2(m.sharpe)} ret ${r2(m.return_pct)}% dd ${r2(m.max_drawdown_pct)}% tpd ${r2(m.trades_per_day)}`
          : `Code ran on ${bars.rows} bars but produced no trades.`,
        forUser: result,
      };
    }
    throw new Error(`Unknown tool ${name}`);
  };
}
