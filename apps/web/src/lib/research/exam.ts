import "server-only";
/**
 * The final exam: step 6 of the tests. Only the signed in user's own press gets here (examActions.ts). No agent, API or MCP
 * tool calls it. The rule, its settings and the days are fixed before any result, and one result is kept for good.
 */
import { randomUUID } from "node:crypto";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { isCryptoMarket } from "@/lib/binance";
import { BACKTEST_RULE, examReady } from "@/lib/checks";
import { holdsPast, perContract } from "@/lib/examLists";
import { db } from "@/lib/db";
import { engine, type ChecksResult, type SpanDays } from "@/lib/engine";
import { withEngineSlot } from "@/lib/slots";
import { inTurn } from "@/lib/turns";
import type { Slot } from "./bars";
import { makeFingerprint, sha256Hex, stableStringify } from "./fingerprint";
import { barLimit, barMinutes, CODE_BARS, TEMPLATE_BARS, type FilledExecution, type IdeaSeries } from "./idea";
import { runCodeExam } from "./ideaCode";
import { daysLeft, MIN_EXAM_DAYS, passOdds, seenList, waitDays, WAITS, type Seen } from "./seenDays";
import { STUDIES } from "./studies";
import { ToolInputError } from "./tools";
import { sameMove, underlying } from "./underlying";

const DAY = 86_400_000;
export const date = (d: string) => new Date(`${d}T00:00:00Z`);
export const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (d: string, n: number) => iso(new Date(date(d).getTime() + n * DAY));
const nextDay = (d: string) => shift(d, 1);
/** The India date. It turns before the next trading day opens anywhere, New York futures included, so a day after it is always new. */
const today = () => iso(new Date(Date.now() + 5.5 * 3_600_000));
/** Today's session may still be trading, and half a day is not a day of an exam. */
const yesterday = () => shift(today(), -1);

export type Row = { id: string; label: string; dataset: unknown; summary: unknown };
export type Subject = {
  run: Row; result: ChecksResult; series: IdeaSeries; start: string; template?: string; code?: string; execution: FilledExecution;
  isEnd: string; rule: string; idea: string; name: string; maxBars: number;
};

/** What is examined, read back from the stored run and never from the browser. */
function subject(run: Row | null): Subject {
  const result = (run?.summary ?? {}) as ChecksResult & { kind?: string };
  if (!run || result.kind !== "checks") throw new ToolInputError("Only an idea that went through the tests can sit the final exam.");
  const ds = (run.dataset ?? {}) as { is_end?: string; request?: Record<string, unknown> };
  const q = ds.request as (IdeaSeries & { start?: string; template?: string; code?: string }) | undefined;
  if (!q || !ds.is_end || Boolean(q.template) === Boolean(q.code)) throw new ToolInputError("This run was saved without its exact rule. Test the idea again first.");
  if (!examReady(result)) throw new ToolInputError(result.exam || result.opened_held_back ? "This idea has had its final exam. The result stays." : "Steps 1 to 5 have to run first.");
  const series: IdeaSeries = { market: q.market, symbol: q.symbol, timeframe: q.timeframe, ...(q.resample_minutes ? { resample_minutes: q.resample_minutes } : {}), ...(q.hours ? { hours: q.hours } : {}) };
  // The costs and the size are not part of the rule, so changing them does not buy a failed idea a second exam.
  const idea = sha256Hex(stableStringify({ on: underlying(series), bar: series.resample_minutes ? `${series.resample_minutes}m` : series.timeframe, hours: series.hours ?? null, template: q.template ?? null, code: q.code ?? null, params: result.params }));
  const maxBars = barLimit(series, q.code ? CODE_BARS : TEMPLATE_BARS);
  // With no start on file every stored day may warm the rule up. Crypto is downloaded, so there only what one test can read.
  const back = isCryptoMarket(series.market) ? shift(ds.is_end, -Math.ceil((maxBars * (barMinutes(series.resample_minutes ? `${series.resample_minutes}m` : series.timeframe) ?? 1440)) / 1440)) : "1990-01-01";
  return {
    run, result, series, start: q.start ?? `${back}T00:00:00Z`, template: q.template, code: q.code, execution: { fee_pct: 0, ...result.execution } as FilledExecution, isEnd: ds.is_end,
    rule: q.template ?? "code", idea, name: run.label.replace(/^(Idea|Checks): /, ""), maxBars,
  };
}

export const load = async (userId: string, runId: string) => subject(await db.searchRun.findFirst({ where: { id: runId, userId }, select: { id: true, label: true, dataset: true, summary: true } }));

/** Everything that showed days of any instrument, deleted runs included: deleting a run does not unsee it. */
export async function allSeen(userId: string): Promise<Seen[]> {
  const [runs, looks] = await Promise.all([
    db.searchRun.findMany({ where: { userId }, select: { id: true, label: true, note: true, createdAt: true, dataset: true, summary: true, grid: true } }),
    db.oosLook.findMany({ where: { userId } }),
  ]);
  return seenList(runs, looks, STUDIES);
}

export const about = (s: Seen) => ({ what: s.what, instrument: s.instrument, first: s.first, last: s.last, runId: s.runId ?? null, source: s.source ?? null, note: s.note ?? null });
export type SeenBy = ReturnType<typeof about>;

export type ExamOption = { first: string; last: string; sessions: number; odds: number | null };
export type ExamChoices = {
  instrument: string; sharpe: number | null; failed: number[];
  /** A futures rule that can hold later than some prop firm allows: a Chicago time, "overnight", or null. */
  late: string | null;
  /** Whole stretches of days nobody has seen. One press uses one up. */
  unseen: ExamOption[]; tooShort: number;
  /** Rules on an index that moves with this one, that may be the same kind. */
  ask: SeenBy[]; different: boolean;
  /** Who saw the held back days. */
  seen: SeenBy[];
  /** Days already seen on this instrument, to look at again when no unseen ones are left. That is not an exam. */
  looks: ExamOption[];
  waits: { months: number; days: number; odds: number | null }[];
};

type Plan = { choices: ExamChoices; spans: SpanDays[]; looks: SpanDays[]; asked: string[]; seenBy: number };

async function plan(userId: string, x: Subject, different: boolean, slot: Slot): Promise<Plan> {
  const from = nextDay(x.isEnd), idea = { ...x.series, rule: x.rule };
  const now = daysLeft(await allSeen(userId), idea, from, yesterday(), different);
  const sat = (await examsOf(userId, x.idea)).some((e) => e.source === "unseen");
  // Dates and bar counts alone. No price of a held back day is read here.
  const ask = [...now.left, ...now.shown];
  const all = sat || !ask.length ? [] : (await slot(() => engine.days({ ...x.series, start: x.start, max_bars: x.maxBars, spans: ask }))).spans;
  const spans = all.slice(0, now.left.length);
  const perYear = x.execution.days_per_year ?? 252, sharpe = x.result.report.metrics.sharpe;
  const odds = (days: number) => (sharpe === null ? null : passOdds(sharpe, days, perYear));
  const option = (s: SpanDays): ExamOption => ({ first: s.first!, last: s.last!, sessions: s.sessions, odds: odds(s.sessions) });
  const long = (s: SpanDays) => s.sessions >= MIN_EXAM_DAYS && Boolean(s.start);
  const enough = spans.filter(long), looks = enough.length ? [] : all.slice(now.left.length).filter(long);
  return {
    spans: enough, looks, seenBy: now.own.length, asked: now.ask.map((s) => `${s.what} (${s.instrument})`),
    choices: {
      instrument: `${x.series.market}/${x.series.symbol}`, sharpe, failed: x.result.steps.flatMap((s, i) => (i < 5 && s.status !== "pass" ? [i + 1] : [])),
      unseen: enough.map(option), tooShort: spans.filter((s) => s.sessions > 0 && s.sessions < MIN_EXAM_DAYS).reduce((n, s) => n + s.sessions, 0),
      late: holdsPast(x.series, x.result.params ?? {}),
      ask: now.ask.map(about), different, seen: now.seen.map(about), looks: looks.map(option),
      waits: WAITS.map((months) => { const days = waitDays(months, perYear); return { months, days, odds: odds(days) }; }),
    },
  };
}

/** One exam at a time over the instruments that share days, so two presses cannot both use them. */
const alone = <T,>(userId: string, s: IdeaSeries, fn: () => Promise<T>) => {
  const group = sameMove(s).map(underlying).sort()[0];
  return inTurn(userId, `EXAM ${group.toUpperCase()}`, Date.now() + 60_000, fn, () => new ToolInputError("Another final exam on these days is running. Nothing was used. Try again when it is done."));
};

export const slotFor = (userId: string): Slot => (fn) => withEngineSlot(userId, fn, Date.now() + 60_000);

/** The exams already started for this exact rule. */
const examsOf = (userId: string, idea: string) => db.finalExam.findMany({ where: { userId, idea }, orderBy: { createdAt: "asc" }, omit: { trades: true } });

export async function refuseFailed(userId: string, x: Subject) {
  if ((await examsOf(userId, x.idea)).some((e) => e.status === "fail"))
    throw new ToolInputError("This exact rule already failed a final exam. A changed rule is a new idea: run it through steps 1 to 5 first.");
}

/** What fits this idea, before any result. */
export async function examChoices(userId: string, runId: string, different: boolean): Promise<ExamChoices> {
  const x = await load(userId, runId);
  await refuseFailed(userId, x);
  return (await plan(userId, x, different, slotFor(userId))).choices;
}

/** Each kind of rule sits the stock exam once, so that exam is stored under the kind and not under the exact rule. */
export const stockIdea = (rule: string) => `stocks/${rule}`;

/** `of` is set on a stock exam that another idea of the same kind has sat. */
export type ExamState = { id: string; source: string; status: string; days: number; firstDay: string; lastDay: string | null; resultId: string | null; created: string; of?: string };

/** Exams already started for the rule of this run. Null when the run cannot sit one. Reads the database only. */
export async function examState(userId: string, run: Row): Promise<ExamState[] | null> {
  let x: Subject;
  try { x = subject(run); } catch { return null; }
  const [own, stocks] = await Promise.all([examsOf(userId, x.idea), examsOf(userId, stockIdea(x.rule))]);
  return [...own, ...stocks].map((e) => ({
    ...(e.source === "stocks" && e.runId !== run.id ? { of: e.label } : {}), id: e.id, source: e.source, status: e.status, days: e.days, firstDay: iso(e.firstDay), lastDay: e.lastDay ? iso(e.lastDay) : null, resultId: e.resultId, created: e.createdAt.toISOString(),
  }));
}

type Exam = NonNullable<ChecksResult["exam"]>;

/** Runs the frozen rule on the span and gives back what to store. Nothing is stored and nothing is shown until `keep` commits. */
async function sit(x: Subject, span: SpanDays, slot: Slot) {
  const first = span.first!, last = span.last!;
  const read = { ...x.series, start: span.start! };
  return x.code
    ? runCodeExam(slot, { series: read, code: x.code, params: x.result.params as Record<string, string | number | boolean>, execution: x.execution }, { first, last, from: span.from!, until: span.until ?? null }, BACKTEST_RULE)
    : slot(() => engine.exam({ ...read, end: span.until ?? undefined, template: x.template, params: x.result.params, execution: x.execution, first, last, rule: BACKTEST_RULE }));
}

/**
 * The result, the look at the days and the exam's own row go in together or not at all: a failure before this uses no days,
 * and no result can be seen without its days being marked.
 */
async function keep(userId: string, x: Subject, r: Awaited<ReturnType<typeof sit>>, exam: Omit<Exam, "first" | "last" | "sessions">, seenBy: number, row: (resultId: string, status: string, trades?: Prisma.InputJsonObject) => Prisma.PrismaPromise<unknown>[]) {
  const seen = exam.source === "seen";
  // Seen days cannot prove a success, but a fail on them is still a fail.
  const note = seen ? `These days were already shown by ${seenBy} earlier run${seenBy === 1 ? " or study" : "s or studies"}. CONTAMINATED OOS: not independent evidence.` : null;
  const steps = x.result.steps.map((s) => (s.key === "held_back"
    ? { ...s, status: seen && r.status === "pass" ? "contaminated" as const : r.status, checks: r.checks, note: [r.note, note].filter(Boolean).join(" ") || null, metrics: r.metrics, market: r.market } : s));
  const days = { first: r.first, last: r.last, sessions: r.sessions };
  // The source's own words stay. It is the same try, so it adds none.
  const { is_idea: _idea, via: _via, client: _client, ms: _ms, ...source } = x.result as ChecksResult & Record<string, unknown>;
  const result = { ...source, steps, held_back: days, opened_held_back: true, exam: { ...exam, ...days } };
  const ds = x.run.dataset as Record<string, unknown>;
  const { fingerprint, trades, ...body } = r;
  // Kept beside the exam, not in the run: one contract's worth, so Prop sim can trade any number of them.
  const bar = x.series.resample_minutes ?? barMinutes(x.series.timeframe) ?? 1;
  const kept = trades && ({ bar, rows: perContract(trades, x.execution.contracts || 1).map(({ session, entry, exit, pnl, mae, mfe }) => ({ session, entry, exit, pnl, mae, mfe })) } as unknown as Prisma.InputJsonObject);
  const id = randomUUID().replaceAll("-", "");
  const label = `Final exam: ${x.name}`.slice(0, 200);
  await db.$transaction([
    db.searchRun.create({
      data: {
        id, userId, label, combinations: 0, grid: { of: x.run.id },
        dataset: { ...ds, of: (ds.of as string | undefined) ?? x.run.id, exam_of: x.run.id, fingerprint: makeFingerprint({ engine: fingerprint, code: x.code, request: { ...(ds.request as object), exam: days }, result: body }) } as unknown as Prisma.InputJsonObject,
        summary: { ...result, seen_before: seen ? seenBy : 0, via: "app" } as unknown as Prisma.InputJsonObject,
      },
    }),
    db.oosLook.create({ data: { userId, series: `${x.series.market}/${x.series.symbol}/${x.series.timeframe}`, oosFirst: date(r.first), oosLast: date(r.last), label, rule: x.rule } }),
    ...row(id, r.status, kept),
  ]);
  return id;
}

/** Sits the exam on one stretch of days nobody has seen, or looks at the seen ones when none are left. Returns the run with the result. */
export async function sitExam(userId: string, a: { runId: string; first: string; last: string; different: boolean }): Promise<string> {
  const x = await load(userId, a.runId), slot = slotFor(userId);
  return alone(userId, x.series, async () => {
    // Everything is worked out again inside the turn: a press a moment ago may have used the days.
    await refuseFailed(userId, x);
    const p = await plan(userId, x, a.different, slot);
    const same = (s: SpanDays) => s.first === a.first && s.last === a.last;
    const span = p.spans.find(same);
    if (!span) {
      const old = p.looks.find(same);
      if (!old) throw new ToolInputError("Those days are no longer unseen, or new days came in. Nothing was used. Open the choices again.");
      return keep(userId, x, await sit(x, old, slot), { source: "seen" }, p.seenBy, () => []);
    }
    const different = a.different ? p.asked : [];
    const r = await sit(x, span, slot);
    return keep(userId, x, r, { source: "unseen", ...(different.length ? { different } : {}) }, 0, (resultId, status, trades) => [db.finalExam.create({
      data: {
        trades,
        userId, runId: x.run.id, idea: x.idea, label: x.name, series: `${x.series.market}/${x.series.symbol}/${x.series.timeframe}`, source: "unseen",
        firstDay: date(r.first), lastDay: date(r.last), days: r.sessions, status, resultId, different, satAt: new Date(),
      },
    })]);
  });
}

/** Freezes the rule today. Its exam is the next `days` trading days, however many ideas wait for the same ones. */
export async function freezeIdea(userId: string, runId: string, days: number): Promise<void> {
  const x = await load(userId, runId);
  if (!WAITS.some((m) => waitDays(m, x.execution.days_per_year ?? 252) === days)) throw new ToolInputError("Choose one of the lengths shown.");
  await alone(userId, x.series, async () => {
    await refuseFailed(userId, x);
    if ((await examsOf(userId, x.idea)).some((e) => e.source === "new_days")) throw new ToolInputError("This rule is already frozen for new days.");
    await db.finalExam.create({
      data: { userId, runId: x.run.id, idea: x.idea, label: x.name, series: `${x.series.market}/${x.series.symbol}/${x.series.timeframe}`, source: "new_days", firstDay: date(nextDay(today())), days, status: "waiting" },
    });
  });
}

/** How far a frozen idea has got: the trading days stored since, out of the ones it needs. */
export async function waited(userId: string, examId: string): Promise<{ have: number; days: number }> {
  const e = await db.finalExam.findFirst({ where: { id: examId, userId, status: "waiting" } });
  if (!e) throw new ToolInputError("No frozen idea with that id is waiting.");
  const x = await load(userId, e.runId);
  const r = await slotFor(userId)(() => engine.days({ ...x.series, max_bars: x.maxBars, spans: [{ first: iso(e.firstDay), last: yesterday() }] }));
  return { have: Math.min(r.spans[0].sessions, e.days), days: e.days };
}

/** Sits a frozen idea's exam on exactly the days fixed when it was frozen. Refused until all of them are stored. */
export async function sitFrozen(userId: string, examId: string): Promise<string> {
  const e = await db.finalExam.findFirst({ where: { id: examId, userId } });
  if (!e) throw new ToolInputError("No frozen idea with that id.");
  const x = await load(userId, e.runId), slot = slotFor(userId);
  return alone(userId, x.series, async () => {
    const now = await db.finalExam.findUnique({ where: { id: e.id }, select: { status: true } });
    if (now?.status !== "waiting") throw new ToolInputError("This exam has been sat. Its result stays.");
    await refuseFailed(userId, x);
    const first = iso(e.firstDay), read = { ...x.series, max_bars: x.maxBars };
    const stored = (await slot(() => engine.days({ ...read, spans: [{ first, last: yesterday() }] }))).spans[0];
    if (stored.sessions < e.days) throw new ToolInputError(`${stored.sessions} of ${e.days} trading days are stored so far. The exam opens when all of them are.`);
    const last = stored.days![e.days - 1];
    const span = (await slot(() => engine.days({ ...read, start: x.start, spans: [{ first, last }] }))).spans[0];
    if (!span.start) throw new ToolInputError("These days hold more bars than one test may read. Nothing was used.");
    const r = await sit(x, span, slot);
    return keep(userId, x, r, { source: "new_days", frozen: iso(e.createdAt) }, 0, (resultId, status, trades) => [
      db.finalExam.update({ where: { id: e.id }, data: { trades, status, resultId, lastDay: date(r.last), satAt: new Date() } }),
    ]);
  });
}

export type SeenInstrument = { key: string; series: string; from: string; to: string; shared: boolean; left: { first: string; last: string }[]; seen: SeenBy[]; earlier: number };

/** Every instrument with days held back: which are left, and who has seen the others. For any idea, so a related index is left out. */
export async function seenPage(userId: string): Promise<SeenInstrument[]> {
  const [all, locks] = await Promise.all([allSeen(userId), db.oosLock.findMany({ where: { userId }, select: { series: true, oosStart: true } })]);
  const start = new Map<string, { from: string; series: string }>();
  for (const l of locks) {
    const [market, symbol = ""] = l.series.split("/"), key = underlying({ market, symbol }), from = iso(l.oosStart), old = start.get(key);
    if (!old || from < old.from) start.set(key, { from, series: l.series });
  }
  const to = yesterday();
  return [...start].map(([key, { from: own, series }]) => {
    const [market, symbol] = key.split("/"), group = sameMove({ market, symbol }).map(underlying);
    const from = group.map((k) => start.get(k)?.from ?? own).sort()[0];
    const days = daysLeft(all, { market, symbol, rule: "" }, from, to, true);
    return { key, series, from, to, shared: group.length > 1, left: days.left, seen: days.own.map(about), earlier: all.filter((s) => s.instrument === key && s.last < from).length };
  }).sort((a, b) => a.key.localeCompare(b.key));
}

/** Trading days in each unseen stretch. Null when the engine cannot say, as for the stand in series of all stocks. */
export const tradingDays = cache(async (userId: string, x: SeenInstrument): Promise<number[] | null> => {
  const [market, symbol, timeframe] = x.series.split("/");
  if (symbol === "*") return null;
  return slotFor(userId)(() => engine.days({ market, symbol, timeframe, spans: x.left })).then((r) => r.spans.map((s) => s.sessions)).catch(() => null);
});

export const examList = async (userId: string) =>
  (await db.finalExam.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, omit: { trades: true } })).map((e) => ({ id: e.id, label: e.label, source: e.source, runId: e.runId, resultId: e.resultId, status: e.status, days: e.days, firstDay: iso(e.firstDay), lastDay: e.lastDay ? iso(e.lastDay) : null }));
