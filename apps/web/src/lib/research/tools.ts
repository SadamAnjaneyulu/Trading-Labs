import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { engine, EngineError, type BacktestResult, type BarsResult, type MlResult, type ScoreResult, type TimeProfileResult, type ValidateResult } from "@/lib/engine";
import { runPythonStrategy } from "@/lib/codeRunner";
import { withEngineSlot } from "@/lib/slots";
import { isToolName, TOOL_SPECS, type ToolName } from "./specs";
import { pageStoredRows, summariseBacktest, summariseProfile, summariseScore, summariseValidation, type OosLookInfo } from "./format";

/**
 * Handlers for the research tool set. One code path for the in app agent, the REST API and MCP,
 * so every caller gets the same checks, the same research ledger entries and the same OOS tracking.
 */

export type ToolContext = { userId: string; via: "agent" | "api" | "mcp" };
/** summary: plain text for a model or a terminal. data: the full JSON result. */
export type ToolResult = { summary: string; data: unknown; runId?: string };

export class ToolInputError extends Error {}

const MAX_CODE_BARS = 200_000;
const MAX_STORED_CHARS = 1_500_000;
const PAGE = 25;

function parse<N extends ToolName>(name: N, args: unknown): z.infer<(typeof TOOL_SPECS)[N]["input"]> {
  const r = TOOL_SPECS[name].input.safeParse(args ?? {});
  if (!r.success)
    throw new ToolInputError(
      `Invalid ${name} request: ${r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
    );
  return r.data as z.infer<(typeof TOOL_SPECS)[N]["input"]>;
}

/** Bars from the engine's column layout to the CSV the sandbox harness reads. */
export function barsToCsv(b: BarsResult): string {
  const c = b.columns;
  const cols = ["ts", "session_date", "open", "high", "low", "close", "volume"];
  const lines = [cols.join(",")];
  for (let i = 0; i < b.rows; i++) lines.push(cols.map((k) => String(c[k]?.[i] ?? "")).join(","));
  return lines.join("\n");
}

/** Keep a stored result under the size limit by dropping per row extras first, then rows. */
function storable(data: Record<string, unknown>): Record<string, unknown> {
  if (JSON.stringify(data).length <= MAX_STORED_CHARS) return data;
  const rows = Array.isArray(data.rows) ? (data.rows as Record<string, unknown>[]) : null;
  if (rows) {
    const slim = { ...data, rows: rows.map(({ monte_carlo: _m, regimes: _r, cost_stress: _c, ...rest }) => rest), stored_note: "Per row Monte Carlo, regimes and cost stress were left out of the stored copy to fit the size limit." };
    if (JSON.stringify(slim).length <= MAX_STORED_CHARS) return slim;
  }
  return { ...data, rows: undefined, buckets: undefined, stored_note: "The result was too large to store in full." };
}

async function ledger(ctx: ToolContext, entry: { label: string; grid: unknown; combinations: number; dataset: unknown; summary: Record<string, unknown> }) {
  const row = await db.searchRun
    .create({
      data: {
        userId: ctx.userId, label: entry.label, grid: entry.grid as object, combinations: entry.combinations,
        dataset: entry.dataset as object, summary: storable({ ...entry.summary, via: ctx.via }) as object,
      },
      select: { id: true },
    })
    .catch((e) => {
      console.error("research ledger write failed", e);
      return null;
    });
  return row?.id;
}

/** Count earlier looks at an overlapping out of sample window on the same series, then log this one. */
async function oosLook(userId: string, series: string, first: string, last: string, label: string): Promise<OosLookInfo> {
  const f = new Date(`${first}T00:00:00Z`);
  const l = new Date(`${last}T00:00:00Z`);
  const looksBefore = await db.oosLook.count({ where: { userId, series, oosFirst: { lte: l }, oosLast: { gte: f } } });
  await db.oosLook.create({ data: { userId, series, oosFirst: f, oosLast: l, label: label.slice(0, 200) } }).catch(() => null);
  return { looksBefore };
}

const seriesKey = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number }) =>
  `${a.market}/${a.symbol}/${a.timeframe}${a.resample_minutes ? `@${a.resample_minutes}m` : ""}`;

const dataset = (a: { market: string; symbol: string; timeframe: string; resample_minutes?: number; start?: string; end?: string }, extra: Record<string, unknown>) => ({
  market: a.market, symbol: a.symbol, timeframe: a.timeframe, resample_minutes: a.resample_minutes ?? null, start: a.start ?? null, end: a.end ?? null, ...extra,
});

export async function runTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolResult> {
  if (!isToolName(name)) throw new ToolInputError(`Unknown tool ${name}`);
  const slot = <T,>(fn: () => Promise<T>) => withEngineSlot(ctx.userId, fn);

  switch (name) {
    case "list_market_data": {
      parse(name, args);
      const { series } = await engine.lakeCoverage();
      return {
        summary: series.length
          ? series.map((s) => `${s.market}/${s.symbol} ${s.timeframe}: ${s.rows} bars, ${s.first} to ${s.last}, ${s.sessions} sessions`).join("\n")
          : "The data lake is empty. No market data has been loaded yet.",
        data: series,
      };
    }
    case "list_instruments": {
      parse(name, args);
      const rows = await db.instrument.findMany({
        where: { userId: ctx.userId },
        select: { market: true, symbol: true, name: true, assetClass: true, exchange: true, currency: true, timezone: true, sessionCutover: true, tickSize: true, pointValue: true, lotSize: true },
        orderBy: [{ market: "asc" }, { symbol: "asc" }],
      });
      return { summary: rows.length ? JSON.stringify(rows) : "The instrument table is empty. Ask the user for point value, lot size and time zone.", data: rows };
    }
    case "list_templates": {
      parse(name, args);
      const t = await engine.templates();
      return {
        summary: Object.entries(t.templates).map(([k, v]) => `${k}(${Object.keys(v.params).join(", ")}): ${v.doc}`).join("\n"),
        data: t.templates,
      };
    }
    case "run_backtest": {
      const a = parse(name, args);
      const r: BacktestResult = await slot(() => engine.backtest(a));
      const runId = await ledger(ctx, {
        label: `Backtest: ${a.template} on ${a.symbol} ${a.timeframe}`, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { from: r.first_session, to: r.last_session, bars: r.bars, execution: r.execution }),
        summary: { kind: "backtest", template: a.template, rows: r.rows },
      });
      return { summary: summariseBacktest(r, { offset: 0, limit: PAGE }, runId), data: r, runId };
    }
    case "validate_strategy": {
      const a = parse(name, args);
      const r: ValidateResult = await slot(() => engine.validate(a));
      const label = `Validation: ${a.template} on ${a.symbol} ${a.timeframe}`;
      const oos = await oosLook(ctx.userId, seriesKey(a), r.out_of_sample.first, r.out_of_sample.last, label);
      const runId = await ledger(ctx, {
        label, grid: a.params, combinations: r.combinations,
        dataset: dataset(a, { is_end: a.is_end, in_sample: r.in_sample, out_of_sample: r.out_of_sample, execution: r.execution }),
        summary: { kind: "validation", ...r, oos_looks_before: oos.looksBefore },
      });
      return { summary: summariseValidation(r, oos, { offset: 0, limit: PAGE }, runId), data: { ...r, oos_looks_before: oos.looksBefore }, runId };
    }
    case "time_of_day_profile": {
      const a = parse(name, args);
      const r: TimeProfileResult = await slot(() => engine.timeProfile(a));
      let oos: OosLookInfo | null = null;
      if (a.is_end) oos = await oosLook(ctx.userId, seriesKey(a), nextDay(a.is_end), r.last_session, `Time profile ${a.group} ${a.bucket_minutes}m`);
      const runId = await ledger(ctx, {
        label: `Time profile: ${a.group === "weekday" ? "weekday" : `${a.bucket_minutes} min`} on ${a.symbol} ${a.timeframe}`,
        grid: { group: a.group, bucket_minutes: a.bucket_minutes, return_kind: a.return_kind, fdr_alpha: a.fdr_alpha, tz: a.tz },
        combinations: r.tests, dataset: dataset(a, { is_end: a.is_end ?? null, sessions: r.sessions }),
        summary: { kind: "time_profile", ...r, oos_looks_before: oos?.looksBefore ?? null },
      });
      let summary = summariseProfile(r, { offset: 0, limit: 120 }, runId);
      if (oos?.looksBefore) summary += `\nCONTAMINATED OOS: this out of sample window on this series was looked at ${oos.looksBefore} times before.`;
      return { summary, data: { ...r, oos_looks_before: oos?.looksBefore ?? null }, runId };
    }
    case "train_ml_model": {
      const a = parse(name, args);
      const key = seriesKey(a);
      // Every earlier ML combination on this series counts toward the deflated Sharpe's trials.
      const prior = await db.searchRun.aggregate({ where: { userId: ctx.userId, label: { startsWith: `ML: ` }, dataset: { path: ["series"], equals: key } }, _sum: { combinations: true } });
      const priorTrials = prior._sum.combinations ?? 0;
      const r: MlResult = await slot(() => engine.ml({ ...a, prior_trials: priorTrials, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0 }));
      const label = `ML: ${a.model} ${a.mode} on ${a.symbol} ${a.timeframe}`;
      const oos = await oosLook(ctx.userId, key, r.out_of_sample.first, r.out_of_sample.last, label);
      const runId = await ledger(ctx, {
        label, grid: { model_params: a.model_params, features: a.features, thresholds: a.thresholds, exits: a.exits ?? null, template: a.template ?? null, template_params: a.template_params ?? null },
        combinations: r.combinations,
        dataset: dataset(a, { series: key, is_end: a.is_end, folds: a.folds, train_mode: a.train_mode, oos_mode: a.oos_mode, in_sample: r.in_sample, out_of_sample: r.out_of_sample, execution: r.execution }),
        summary: { ...r, oos_looks_before: oos.looksBefore },
      });
      const pct = (v: number | null) => (v == null ? "n/a" : `${v.toFixed(1)}%`);
      const ic = (v: number | null) => (v == null ? "n/a" : v.toFixed(3));
      const models = r.models
        .map((m) => {
          const d = m.diagnostics;
          const top = Object.entries(m.feature_weight).filter(([, w]) => w != null).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).slice(0, 3).map(([f]) => f);
          return `Model ${JSON.stringify(m.model_settings)}${m.intraday_label ? " (intraday label)" : ""}: hit rate IS ${pct(d.in_sample.hit_rate)} OOS ${pct(d.out_of_sample.hit_rate)}, information coefficient IS ${ic(d.in_sample.information_coefficient)} OOS ${ic(d.out_of_sample.information_coefficient)}, top features ${top.join(", ") || "none"}`;
        })
        .join("\n");
      const head = `Prior ML combinations on this series: ${priorTrials} (counted in the deflated Sharpe).${r.unfiltered ? `\nTemplate without the filter: IS ${JSON.stringify(r.unfiltered.in_sample)} | OOS ${JSON.stringify(r.unfiltered.out_of_sample)}` : ""}`;
      return {
        summary: `${models}\n${head}\n${summariseValidation({ ...r, template: `ML ${a.model} (${a.mode})` }, oos, { offset: 0, limit: PAGE }, runId)}`,
        data: { ...r, prior_trials: priorTrials, oos_looks_before: oos.looksBefore },
        runId,
      };
    }
    case "run_python_strategy": {
      const a = parse(name, args);
      const bars = await slot(() =>
        engine.lakeBars({ market: a.market, symbol: a.symbol, timeframe: a.timeframe, start: a.start, end: a.end, limit: MAX_CODE_BARS, resample_minutes: a.resample_minutes }),
      );
      if (!bars.rows) throw new EngineError("No bars for that market, symbol, timeframe and date range.");
      if (bars.truncated) throw new EngineError(`More than ${MAX_CODE_BARS.toLocaleString("en-US")} bars; narrow the dates or resample.`);
      const run = await runPythonStrategy(a.code, barsToCsv(bars), a.execution);
      const ts = bars.columns.ts as string[];
      const meta = { market: a.market, symbol: a.symbol, timeframe: a.timeframe, bars: bars.rows, first: ts[0], last: ts[ts.length - 1], execution: a.execution, trades: run.trades, code: a.code };
      if (!run.trades) {
        await ledger(ctx, { label: `AI code: ${a.symbol} ${a.timeframe}`, grid: { code: a.code }, combinations: 1, dataset: dataset(a, meta), summary: { kind: "code", trades: 0 } });
        return { summary: `Code ran on ${bars.rows} bars but produced no trades.`, data: { kind: "code_run", ...meta, score: null } };
      }
      const score: ScoreResult = await slot(() =>
        engine.score({
          trades_csv: run.tradesCsv, capital: a.execution.capital, days_per_year: a.execution.days_per_year ?? 252, n_trials: a.n_trials,
          is_end: a.is_end, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0,
        }),
      );
      const label = `AI code: ${a.symbol} ${a.timeframe}`;
      const oos = a.is_end && score.out_of_sample ? await oosLook(ctx.userId, seriesKey(a), nextDay(a.is_end), meta.last.slice(0, 10), label) : undefined;
      const runId = await ledger(ctx, { label, grid: { code: a.code }, combinations: 1, dataset: dataset(a, meta), summary: { kind: "code", score, oos_looks_before: oos?.looksBefore ?? null } });
      return {
        summary: `AI written code ran on ${bars.rows} bars (${meta.first} to ${meta.last}) and made ${run.trades} trades.${runId ? ` Run id ${runId}.` : ""}\n${summariseScore(score, oos)}`,
        data: { kind: "code_run", ...meta, score, oos_looks_before: oos?.looksBefore ?? null },
        runId,
      };
    }
    case "score_trades": {
      const a = parse(name, args);
      const r: ScoreResult = await slot(() => engine.score({ ...a, extra_costs: a.extra_costs ?? [], monte_carlo_runs: a.monte_carlo_runs ?? 0 }));
      return { summary: summariseScore(r) + (a.is_end ? "\nOut of sample looks are not tracked for pasted trade lists; keep your own count." : ""), data: r };
    }
    case "list_research_runs": {
      const a = parse(name, args);
      const rows = await db.searchRun.findMany({
        where: { userId: ctx.userId }, orderBy: { createdAt: "desc" }, take: a.limit ?? 20,
        select: { id: true, label: true, combinations: true, createdAt: true },
      });
      return {
        summary: rows.length ? rows.map((r) => `${r.id} | ${r.createdAt.toISOString().slice(0, 16)} | ${r.label} | ${r.combinations} combinations`).join("\n") : "No research runs yet.",
        data: rows,
      };
    }
    case "get_research_run": {
      const a = parse(name, args);
      const r = await db.searchRun.findFirst({ where: { id: a.id, userId: ctx.userId } });
      if (!r) throw new ToolInputError("No research run with that id.");
      const page = { offset: a.offset ?? 0, limit: a.limit ?? 50 };
      const stored = (r.summary ?? {}) as Record<string, unknown>;
      const rows = (Array.isArray(stored.rows) ? stored.rows : Array.isArray(stored.buckets) ? stored.buckets : null) as Parameters<typeof pageStoredRows>[0] | null;
      const { rows: _rows, buckets: _buckets, ...rest } = stored;
      const head = `${r.label} (${r.createdAt.toISOString().slice(0, 16)}), ${r.combinations} combinations.\nDataset: ${JSON.stringify(r.dataset)}\nGrid: ${JSON.stringify(r.grid)}\nResult: ${JSON.stringify(rest).slice(0, 8000)}`;
      return {
        summary: rows ? `${head}\n${pageStoredRows(rows, page, r.id)}` : head,
        data: { id: r.id, label: r.label, createdAt: r.createdAt, grid: r.grid, dataset: r.dataset, summary: { ...rest, rows: rows?.slice(page.offset, page.offset + page.limit) } },
      };
    }
  }
}

function nextDay(d: string): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
