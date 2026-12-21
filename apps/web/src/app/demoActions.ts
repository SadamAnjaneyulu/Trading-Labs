"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { loadDemoBars, monitorStrategy, runFundedLab, saveLabResult, type Result } from "./actions";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { runAgent } from "@/lib/ai";
import { db } from "@/lib/db";
import { demoBacktest, demoDates, demoEvaluation, demoKey, demoName, demoPrompt, demoSeries } from "@/lib/demo";
import { demoBook, demoForwardCsv, demoStrategy, demoStrategyId, replayDemoQuote } from "@/lib/demoStore";
import { engine, EngineError, type BacktestResult, type ValidateResult } from "@/lib/engine";
import { initial, PaperError } from "@/lib/paper";
import { applyPaper } from "@/lib/paperStore";
import { runTool, ToolInputError } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";

async function act<T>(task: (userId: string) => Promise<T>): Promise<Result<T>> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId || !isAdminEmail(session?.user?.email)) return { ok: false, error: "Sign in as a desk admin to run the demo." };
  try {
    return { ok: true, data: await task(userId) };
  } catch (error) {
    if (error instanceof EngineError || error instanceof PaperError || error instanceof ToolInputError)
      return { ok: false, error: error.message };
    console.error("Demo action failed", error);
    return { ok: false, error: "The demo step could not finish. Try again or reload the page." };
  }
}

function data<T>(result: Result<T>): T {
  if (!result.ok) throw new EngineError(result.error);
  return result.data;
}

async function loaded(userId: string) {
  const strategy = await demoStrategy(userId);
  if (!strategy) throw new EngineError("Load the synthetic data first.");
  return strategy;
}

async function withTrades(userId: string) {
  const strategy = await loaded(userId);
  if (!strategy._count.trades) throw new EngineError("Run the development backtest first.");
  return strategy;
}

export async function setupDemo() {
  return act(async userId => {
    const series = data(await loadDemoBars());
    const id = demoStrategyId(userId);
    const where = { userId_series: { userId, series: demoKey } };
    await db.$transaction([
      db.strategy.upsert({
        where: { id, userId },
        create: { id, userId, name: demoName, instrument: demoSeries.symbol, timeframe: demoSeries.timeframe,
          market: "US futures prop", notes: demoPrompt, stage: "research" },
        update: {},
      }),
      db.oosLock.upsert({
        where,
        create: { userId, series: demoKey, oosStart: new Date(demoDates.holdout), reason: "Reserved for the demo validation" },
        update: {},
      }),
    ]);
    revalidatePath("/app", "layout");
    return { series, strategyId: id };
  });
}

async function runAndSave(userId: string, viaAgent: boolean) {
  const strategy = await loaded(userId);
  const r = await runTool({ userId, via: viaAgent ? "agent" : "demo" }, "run_backtest", demoBacktest);
  const result = r.data as BacktestResult;
  const m = result.rows[0].metrics;
  if (!result.trades?.length) throw new EngineError("The engine returned no development trades.");
  const csv = result.trades.map(t => `${t.exit_ts},${t.pnl},${t.mae},${t.mfe}`).join("\n");
  data(await saveLabResult({
    strategyId: strategy.id, as: "backtest", tradesCsv: csv, daysPerYear: 252,
    metrics: { trades: m.total_trades, win: m.win_rate, pf: m.profit_factor, sharpe: m.sharpe, ret: m.return_pct,
      dd: m.max_drawdown_pct, tpd: m.trades_per_day, pfInfinite: m.profit_factor_infinite },
  }));
  return { result, summary: r.summary };
}

export async function runDemoBacktest() {
  return act(async userId => (await runAndSave(userId, false)).result);
}

export async function askDemoAgent() {
  return act(async userId => {
    await loaded(userId);
    if (!agentReady()) throw new EngineError("The model provider is unavailable. Use Run backtest to continue.");
    let backtest: ReturnType<typeof runAndSave> | undefined;
    const reply = await runAgent(
      [{ role: "user", content: demoPrompt + "\nUse the built-in demo backtest tool settings. This guided exercise only runs the specified development backtest. Do not call validation or Python." }],
      { GROQ_API_KEY: process.env.GROQ_API_KEY, CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN },
      async (tool) => {
        if (tool === "list_market_data") return { forModel: `${demoKey}, 18,720 bars, 240 sessions, ${demoDates.first} through ${demoDates.last}. Holdout locked from ${demoDates.holdout}.` };
        if (tool === "list_instruments") return { forModel: JSON.stringify({ ...demoSeries, timezone: "America/Chicago", ...demoBacktest.execution }) };
        if (tool !== "run_backtest") throw new ToolInputError("This exercise supports the built-in development backtest.");
        // The on-screen prompt describes this exact run. Keep the model scoped to the fixture.
        backtest ??= runAndSave(userId, true);
        const r = await backtest;
        return { forModel: r.summary };
      },
      fetch,
      "guided research demo",
    );
    if (!backtest && !reply.ok) throw new EngineError(reply.error);
    if (!backtest) throw new EngineError("The agent did not start a backtest. Use Run backtest to continue.");
    const completed = await backtest;
    return { result: completed.result, answer: reply.ok ? reply.text : "", warning: reply.ok ? null : reply.error };
  });
}

export async function validateDemo() {
  return act(async userId => {
    await withTrades(userId);
    const run = await runTool({ userId, via: "demo" }, "validate_strategy", {
      ...demoBacktest, is_end: demoDates.inEnd, end: "2025-12-06", extra_costs: [25], count_prior_trials: true,
    });
    return run.data as ValidateResult & { oos_looks_before: number };
  });
}

export async function simulateDemo(contracts: number) {
  return act(async userId => {
    const strategy = await withTrades(userId);
    if (!Number.isInteger(contracts) || contracts < 1 || contracts > 6) throw new EngineError("Choose 1 to 6 contracts.");
    const result = data(await runFundedLab({
      lists: [{ strategyId: strategy.id, name: demoName, contracts }],
      rules: demoEvaluation, n_sims: 10_000, seed: 1, block: 1, oos_start: null,
      days_per_year: 252, label: demoName,
    }));
    const row = result.runs[0];
    if (!row || row.error) throw new EngineError(row?.error ?? "The simulation returned no results.");
    return row;
  });
}

export async function updateDemoPaper(action: "open" | "buy" | "close" | "quote" | "cancel", version?: number) {
  return act(async userId => {
    const strategy = await withTrades(userId);
    let book = await demoBook(strategy.id);
    if (action === "open" && !book) {
      if (await db.paperBook.count({ where: { strategy: { userId } } }) >= 30) throw new PaperError("Maximum 30 paper books.");
      await db.paperBook.createMany({
        data: [{ strategyId: strategy.id, provider: "Manual", symbol: demoSeries.symbol, state: initial,
          settings: { currency: "USD", point: 5, tick: 0.25, fee: 2, slip: 1, max: 1, loss: 100 } }],
        skipDuplicates: true,
      });
      book = await demoBook(strategy.id);
    }
    if (!book) throw new PaperError("Open the demo paper book first.");
    if (action === "open") return book;
    if (book.version !== version) throw new PaperError("Book changed. Reload before retrying.");
    if (action === "quote") {
      if (!book.state.pending) throw new PaperError("Queue an instruction before sending a demo quote.");
      await replayDemoQuote(userId, book);
    } else if (action === "buy" || action === "close") {
      if (book.state.qty < 0) throw new PaperError("Close the short position in Paper trading before replaying the demo.");
      await applyPaper(userId, book.id, { kind: "order", order: { side: action, units: 1 } }, version);
    } else if (action === "cancel") {
      await applyPaper(userId, book.id, { kind: "cancel" }, version);
    } else {
      throw new PaperError("Unknown demo paper action.");
    }
    return demoBook(strategy.id);
  });
}

export async function monitorDemo() {
  return act(async userId => {
    const strategy = await withTrades(userId);
    if (!strategy.forwardSnapshot) {
      const tradesCsv = await demoForwardCsv();
      const m = await withEngineSlot(userId, () => engine.metrics({
        trades_csv: tradesCsv, capital: 50_000, days_per_year: 252, n_trials: 1, trial_sharpe_sd_annual: 0,
      }));
      data(await saveLabResult({
        strategyId: strategy.id, as: "forward", mode: "paper", source: "Generic CSV", tradesCsv,
        metrics: { trades: m.total_trades, win: m.win_rate, pf: m.profit_factor, sharpe: m.sharpe,
          ret: m.return_pct, dd: m.max_drawdown_pct, tpd: m.trades_per_day },
      }));
    }
    return data(await monitorStrategy({ strategyId: strategy.id, cutoff: null }));
  });
}
