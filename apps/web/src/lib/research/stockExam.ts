import "server-only";
/**
 * The stock exam: the frozen rule on 50 stocks nobody has opened, run on the bulk workflow. The stocks are drawn at random
 * and stored before anything runs. Only the signed in user's own press gets here (examActions.ts), as for every final exam.
 */
import { randomInt, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { indiaFee } from "@/lib/baseCosts";
import { bulkRunState, dispatchBulk } from "@/lib/bulk";
import { BACKTEST_RULE } from "@/lib/checks";
import { db } from "@/lib/db";
import { engine, type StockExamResult } from "@/lib/engine";
import { inTurn } from "@/lib/turns";
import type { Slot } from "./bars";
import { about, allSeen, date, iso, load, refuseFailed, slotFor, stockIdea, type SeenBy, type Subject } from "./exam";
import { makeFingerprint } from "./fingerprint";
import { barMinutes, INDIA_HOURS } from "./idea";
import { MIN_EXAM_DAYS, passOdds, stocksLeft } from "./seenDays";
import { ToolInputError } from "./tools";
import { SLIPPAGE_PCT } from "./universe";

export const EXAM_STOCKS = 50;

export type StockOption = {
  first: string; last: string; sessions: number; odds: number | null; size: number;
  /** Unopened names the draw is made from, the length of the list they come from, and its year. */
  unopened: number; ranked: number; year: string;
  fee_pct: number; slippage_pct: number;
  /** This kind of rule on an index over some of these days. */
  index: SeenBy[];
};
/** `why` says what stands in the way. `ask` lists rules in code on shares, which may be the same kind. */
export type StockChoice = { option: StockOption | null; why: string | null; ask: SeenBy[] };

const no = (why: string, ask: SeenBy[] = []): StockChoice & { fresh: string[]; asked: string[] } => ({ option: null, why, ask, fresh: [], asked: [] });

/** What the rule itself rules out. Null when it can sit the exam. */
export function cannotSit(x: Pick<Subject, "template" | "series"> & { result: { params: Record<string, unknown> } }): string | null {
  const p = x.result.params;
  if (!x.template) return "Rules written as code cannot sit the stock exam yet.";
  if (!/^(nse|bse)/.test(x.series.market)) return "The stored stocks are Indian, so this exam is for rules tested on an Indian market.";
  if (p.stop_type === "points" || p.target_type === "points") return "This rule's stop or target is in points, and a point means something else on every stock.";
  if (!p.intraday) return "This rule holds overnight. Stored stock prices are not adjusted for splits, so a split would count as a loss of half or more.";
  return null;
}

async function choice(userId: string, x: Subject, different: boolean, slot: Slot) {
  const bad = cannotSit(x);
  if (bad) return no(bad);
  const sat = await db.finalExam.findMany({ where: { userId, source: "stocks" }, select: { idea: true, stocks: true } });
  if (sat.some((e) => e.idea === stockIdea(x.rule))) return no("This kind of rule has had its stock exam. A changed version is the same kind.");
  const [pool, all] = await Promise.all([slot(() => engine.stockPool()), allSeen(userId)]);
  const after = iso(new Date(date(x.isEnd).getTime() + 86_400_000)), first = after > pool.first ? after : pool.first;
  const left = stocksLeft(all, x.rule, pool.stocks, sat.flatMap((e) => e.stocks as string[]), first, pool.last);
  if (left.same.length) return no("This kind of rule was already shown on stocks over these days.");
  const ask = left.ask.map(about);
  if (ask.length && !different) return no("Say first whether the rules above are the same kind as yours.", ask);
  if (left.fresh.length < EXAM_STOCKS) return no(`Only ${left.fresh.length} stocks are left that nobody has opened, and the exam needs ${EXAM_STOCKS}.`, ask);
  // The exchange's trading days. Dates alone, no price.
  const days = (await slot(() => engine.days({ market: "nse", symbol: "NIFTY", timeframe: "1m", hours: INDIA_HOURS, spans: [{ first, last: pool.last }] }))).spans[0];
  if (days.sessions < MIN_EXAM_DAYS) return no(`Only ${days.sessions} trading days come after the ones this idea was built on, and an exam takes ${MIN_EXAM_DAYS}.`, ask);
  const sharpe = x.result.report.metrics.sharpe, fee = indiaFee("nse", left.fresh[0], false)!;
  const option: StockOption = {
    first: days.first!, last: days.last!, sessions: days.sessions, odds: sharpe === null ? null : passOdds(sharpe, days.sessions), size: EXAM_STOCKS,
    unopened: left.fresh.length, ranked: pool.ranked, year: pool.ranked_to.slice(0, 4), fee_pct: fee.pct, slippage_pct: SLIPPAGE_PCT, index: left.index.map(about),
  };
  return { option, why: null, ask, fresh: left.fresh, asked: ask.map((s) => `${s.what} (${s.instrument})`) };
}

/** Whether this idea can sit the stock exam, before any result. A lake that cannot answer must not hide the other exams. */
export async function stockChoice(userId: string, runId: string, different: boolean): Promise<StockChoice> {
  const c = await choice(userId, await load(userId, runId), different, slotFor(userId)).catch((e: Error) => no(e.message));
  return { option: c.option, why: c.why, ask: c.ask };
}

/** `n` names out of `from`, every set equally likely. */
export function draw(from: string[], n: number): string[] {
  const a = [...from];
  for (let i = 0; i < n; i++) { const j = randomInt(i, a.length); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n).sort();
}

const start = (id: string) => dispatchBulk(id, { kind: "stock_exam", run_id: id });

/** Draws the stocks, stores them with the rule, and starts the exam. GitHub is told the id only, because its logs are public. */
export async function sitStocks(userId: string, a: { runId: string; first: string; last: string; different: boolean }): Promise<void> {
  const x = await load(userId, a.runId), slot = slotFor(userId);
  await inTurn(userId, "EXAM STOCKS", Date.now() + 60_000, async () => {
    await refuseFailed(userId, x);
    const c = await choice(userId, x, a.different, slot);
    if (!c.option) throw new ToolInputError(`${c.why} Nothing was used.`);
    const o = c.option;
    if (o.first !== a.first || o.last !== a.last) throw new ToolInputError("New days came in since you opened the choices. Nothing was used. Open them again.");
    const id = randomUUID().replaceAll("-", ""), stocks = draw(c.fresh, EXAM_STOCKS), s = x.series;
    await engine.storeStockExam(id, {
      template: x.template, params: x.result.params, resample_minutes: s.resample_minutes ?? (s.timeframe === "1m" ? null : barMinutes(s.timeframe)), hours: s.hours ?? INDIA_HOURS,
      start: x.start, first: o.first, last: o.last, stocks, fee_pct: o.fee_pct, slippage_pct: o.slippage_pct, intrabar: x.execution.intrabar, rule: BACKTEST_RULE, rule_mode: "all",
    });
    await db.finalExam.create({
      data: {
        id, userId, runId: x.run.id, idea: stockIdea(x.rule), label: x.name, series: `${s.market}/${s.symbol}/${s.timeframe}`, source: "stocks",
        firstDay: date(o.first), lastDay: date(o.last), days: o.sessions, status: "running", stocks, different: a.different ? c.asked : [],
      },
    });
    try {
      await start(id);
    } catch (e) {
      await db.finalExam.delete({ where: { id } });
      throw new ToolInputError(`${(e as Error).message} Nothing was used.`);
    }
  }, () => new ToolInputError("Another stock exam is starting. Nothing was used. Try again in a minute."));
}

const running = async (userId: string, examId: string) => {
  const e = await db.finalExam.findFirst({ where: { id: examId, userId, source: "stocks" } });
  if (!e) throw new ToolInputError("No stock exam with that id.");
  return e;
};

export type StockProgress = { resultId: string | null; state: string; failed: boolean };

/** How far a started exam has got. A finished one is stored here, with the days marked as seen on its stocks, before it is shown. */
export async function stockProgress(userId: string, examId: string): Promise<StockProgress> {
  const e = await running(userId, examId);
  if (e.resultId) return { resultId: e.resultId, state: "Finished.", failed: false };
  const r = (await engine.bulkResult(e.id, 0, 500, "all")) as unknown as (StockExamResult & { run_id: string; rows_total: number; offset: number }) | null;
  if (!r) {
    const gh = await bulkRunState(e.id).catch(() => null);
    if (gh?.status === "completed" && gh.conclusion !== "success") return { resultId: null, failed: true, state: "It broke off on GitHub before there was a result." };
    return { resultId: null, failed: false, state: gh ? `Running on GitHub (${gh.status.replaceAll("_", " ")}).` : "Waiting for GitHub to start it." };
  }
  const { run_id: _run, rows_total: _total, offset: _offset, ...result } = r;
  const x = await load(userId, e.runId), id = randomUUID().replaceAll("-", ""), label = `Final exam on ${result.rows.length} stocks: ${e.label}`.slice(0, 200);
  const ds = x.run.dataset as { of?: string; request?: object };
  const stored = await db.$transaction(async (tx) => {
    // Two open pages may both find the result. The first one stores it.
    const first = await tx.finalExam.updateMany({ where: { id: e.id, status: "running" }, data: { status: result.status, resultId: id, satAt: new Date() } });
    if (!first.count) return false;
    await tx.searchRun.create({
      data: {
        id, userId, label, combinations: 0, grid: { of: x.run.id },
        dataset: { universe: `${result.rows.length} nse stocks`, timeframe: x.series.resample_minutes ? `${x.series.resample_minutes}m` : x.series.timeframe, of: ds.of ?? x.run.id, exam_of: x.run.id, fingerprint: makeFingerprint({ request: { ...ds.request, stocks: e.stocks }, result }) } as unknown as Prisma.InputJsonObject,
        summary: { ...result, rule: x.rule, params: x.result.params, different: e.different, via: "app" } as unknown as Prisma.InputJsonObject,
      },
    });
    await tx.oosLook.createMany({ data: result.rows.map((s) => ({ userId, series: `nse/${s.symbol}/1m`, oosFirst: date(result.first), oosLast: date(result.last), label, rule: x.rule })) });
    return true;
  });
  return stored ? { resultId: id, state: "Finished.", failed: false } : { resultId: (await running(userId, examId)).resultId, state: "Finished.", failed: false };
}

/** Runs an exam that broke off again, with the same stocks and days. */
export async function restartStocks(userId: string, examId: string): Promise<void> {
  if (!(await stockProgress(userId, examId)).failed) throw new ToolInputError("This exam has not broken off.");
  await start(examId).catch((e: Error) => { throw new ToolInputError(e.message); });
}
