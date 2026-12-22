"use server";

import { checkLock } from "@/lib/research/oosLock";
import { evidenceFromRun, keepJudgements } from "@/lib/runEvidence";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { auth, requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError, EngineTimeoutError } from "@/lib/engine";
import { deleteInboxObject, directUploads, MAX_UPLOAD_BYTES, presignInboxUpload } from "@/lib/storage";
import { createHash, randomUUID } from "node:crypto";
import { GATES, MARKETS, STAGE_IDS, type Validation } from "@/lib/constants";
import { withEngineSlot } from "@/lib/slots";
import { isAdminEmail } from "@/lib/admin";
import { currencyFor, SOURCES } from "@/lib/propDesk";
import { newKey } from "@/lib/apiKeys";
import { checkDeskSize, storedTradesCsv } from "@/lib/deskTrades";
import { fundedSchema, rulesSchema, simulateFunded, type PayoutInput, type RulesInput } from "@/lib/fundedRun";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * One ingest per series at a time across all instances; a lock older than 10 minutes is stale.
 * When the engine call times out the engine may still be writing, so the lock is left to go stale
 * instead of being released early.
 */
async function withIngestLock<T>(key: string, userId: string, fn: () => Promise<T>): Promise<T> {
  await db.ingestLock.deleteMany({ where: { key, createdAt: { lt: new Date(Date.now() - 10 * 60_000) } } });
  try {
    await db.ingestLock.create({ data: { key, userId } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new EngineError("Another upload into this series is still running. Try again when it finishes.");
    throw e;
  }
  let release = true;
  try {
    return await fn();
  } catch (e) {
    if (e instanceof EngineTimeoutError) release = false;
    throw e;
  } finally {
    if (release) await db.ingestLock.delete({ where: { key } }).catch(() => null);
  }
}

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof EngineError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ` : "") + i.message).join("; ") };
    console.error(e);
    return { ok: false, error: e instanceof Error && e.message === "Not signed in" ? "Your session ended. Sign in again." : "Something went wrong. Try again." };
  }
}

const finite = z.number().finite();
const optNum = finite.nullable().optional();
const deskSchema = z
  .object({ trades: optNum, win: optNum, pf: optNum, sharpe: optNum, ret: optNum, dd: optNum, tpd: optNum, since: z.string().max(20).optional(), pfInfinite: z.boolean().optional() })
  .strict();
const validationSchema = z
  .object({
    trials: optNum, dsr: optNum, pbo: optNum, wfe: optNum, null: optNum, top5: optNum,
    cost: z.enum(["", "pass", "fail"]).optional(),
    cross: z.enum(["", "na", "pass", "fail"]).optional(),
    oos: z.enum(["", "untouched", "contaminated"]).optional(),
    from: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const text = (max: number) => z.string().max(max).default("");
const strategySchema = z.object({
  id: z.string().cuid().optional(),
  name: z.string().trim().min(1, "Name is required").max(120),
  market: z.enum(MARKETS),
  instrument: text(200),
  timeframe: text(40),
  stage: z.enum(STAGE_IDS),
  account: text(120),
  hypothesis: text(4000),
  mechanism: text(4000),
  rules: text(8000),
  falsify: text(4000),
  notes: text(8000),
  backtest: deskSchema,
  forward: deskSchema,
  validation: validationSchema,
});

export type StrategyInput = z.input<typeof strategySchema>;

export async function saveStrategy(input: StrategyInput) {
  return run(async () => {
    const userId = await requireUserId();
    // Backtest and forward metrics and the computed checks come only from runs and imported trade lists.
    const { id, backtest: _backtest, forward: _forward, validation, ...d } = strategySchema.parse(input);
    if (id) {
      const stored = await db.strategy.findFirst({ where: { id, userId }, select: { validation: true } });
      if (!stored) throw new EngineError("Strategy not found");
      const checks = keepJudgements((stored.validation ?? {}) as Validation, validation);
      const r = await db.strategy.updateMany({ where: { id, userId }, data: { ...d, validation: checks } });
      if (r.count === 0) throw new EngineError("Strategy not found");
      revalidatePath("/app", "layout");
      return { id };
    }
    if ((await db.strategy.count({ where: { userId } })) >= 1000) throw new EngineError("You have reached 1,000 strategies. Delete some to add more.");
    const s = await db.strategy.create({ data: { ...d, backtest: {}, forward: {}, validation: keepJudgements({}, validation), userId } });
    revalidatePath("/app", "layout");
    return { id: s.id };
  });
}

export async function deleteStrategy(id: string) {
  return run(async () => {
    const userId = await requireUserId();
    await db.strategy.deleteMany({ where: { id, userId } });
    revalidatePath("/app", "layout");
    return null;
  });
}

const ledgerSchema = z.object({
  strategyId: z.string().cuid(),
  change: z.string().trim().min(1).max(500),
  reason: text(1000),
  dataset: text(300),
  combos: z.number().int().nonnegative().nullable().optional(),
  result: text(1000),
  decision: z.enum(["Continue", "Modify", "Freeze", "Promote", "Kill"]),
});

export async function addLedgerEntry(input: z.input<typeof ledgerSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = ledgerSchema.parse(input);
    const owns = await db.strategy.count({ where: { id: d.strategyId, userId } });
    if (!owns) throw new EngineError("Strategy not found");
    const e = await db.ledgerEntry.create({ data: { ...d, combos: d.combos ?? null } });
    await db.strategy.update({ where: { id: d.strategyId }, data: { updatedAt: new Date() } });
    revalidatePath(`/app/strategies/${d.strategyId}`);
    return e;
  });
}

export async function deleteLedgerEntry(id: string) {
  return run(async () => {
    const userId = await requireUserId();
    await db.ledgerEntry.deleteMany({ where: { id, strategy: { userId } } });
    revalidatePath("/app", "layout");
    return null;
  });
}

export async function saveGates(input: Record<string, number | null>) {
  return run(async () => {
    const userId = await requireUserId();
    const shape = Object.fromEntries(GATES.map((g) => [g.key, finite.nullable()]));
    const gates = z.object(shape).strict().parse(input);
    await db.settings.upsert({ where: { userId }, create: { userId, gates }, update: { gates } });
    revalidatePath("/app", "layout");
    return gates;
  });
}

// ---------- metrics lab ----------
const metricsSchema = z.object({
  trades_csv: z.string().min(1).max(2_000_000),
  capital: finite.positive(),
  days_per_year: z.union([z.literal(252), z.literal(365)]),
  n_trials: z.number().int().min(1),
  trial_sharpe_sd_annual: finite.min(0),
});

export async function computeMetrics(input: z.input<typeof metricsSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const body = metricsSchema.parse(input);
    return withEngineSlot(userId, () => engine.metrics(body));
  });
}

const labSaveSchema = z.object({
  strategyId: z.string().cuid(),
  as: z.enum(["backtest", "forward"]),
  mode: z.enum(["paper", "live"]).optional(),
  source: z.enum(SOURCES).optional(),
  metrics: deskSchema,
  tradesCsv: z.string().max(2_000_000).optional(),
  dsr: finite.nullable().optional(),
  top5: finite.nullable().optional(),
  trials: z.number().int().min(1).optional(),
  daysPerYear: z.union([z.literal(252), z.literal(365)]).optional(),
});

export async function saveLabResult(input: z.input<typeof labSaveSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = labSaveSchema.parse(input);
    const s = await db.strategy.findFirst({ where: { id: d.strategyId, userId } });
    if (!s) throw new EngineError("Strategy not found");
    const m = d.metrics;
    if (d.as === "forward") {
      if (!d.tradesCsv || !d.mode || !d.source) throw new EngineError("Select a source and supply the full forward trade list.");
      const csv = d.tradesCsv;
      const { trades, rejected_lines } = await withEngineSlot(userId, () => engine.parseTrades({ trades_csv: csv }));
      const header = /^\s*"?date"?\s*[,;\t]\s*"?pnl"?\s*(?:[,;\t]|$)/im.test(csv.trimStart().split("\n", 1)[0]);
      if (rejected_lines > (header ? 1 : 0)) throw new EngineError("Remove invalid forward rows before replacing history. Use date,pnl with an optional header.");
      if (trades.length !== m.trades) throw new EngineError("Trade count changed. Recompute before saving.");
      // Keep sorted close days and net outcomes only. Broker identifiers and free text stay out of storage.
      const snapshot = { source: d.source, mode: d.mode, count: trades.length,
        tradesCsv: trades.map((t) => `${t.day},${t.pnl}`).join("\n") };
      await db.strategy.update({ where: { id: s.id }, data: {
        forward: { ...m, since: trades[0].day },
        validation: { ...((s.validation ?? {}) as Validation), from: { ...((s.validation ?? {}) as Validation).from, forward: "import" } },
        forwardSnapshot: { upsert: { create: snapshot, update: snapshot } },
      } });
    } else {
      // A new backtest replaces the evidence that was computed from the old trade list, even when the
      // new value is empty, so the gates never grade a new backtest on old numbers.
      const v = { ...((s.validation ?? {}) as object) } as Record<string, unknown>;
      v.dsr = d.dsr ?? null;
      v.top5 = d.top5 ?? null;
      v.trials = d.trials ?? null;
      const from: Record<string, string> = { ...((v.from ?? {}) as Record<string, string>), backtest: "import" };
      for (const k of ["dsr", "top5", "trials"]) {
        if (v[k] === null) delete from[k];
        else from[k] = "import";
      }
      v.from = from;
      // Trades are stored one row per trade, normalised by the engine's parser (the same one the metrics used).
      const parsed = d.tradesCsv ? await engine.parseTrades({ trades_csv: d.tradesCsv }) : null;
      await db.$transaction([
        db.trade.deleteMany({ where: { strategyId: s.id } }),
        ...(parsed
          ? [db.trade.createMany({
              data: parsed.trades.map((t, i) => ({ strategyId: s.id, tsText: t.ts, day: new Date(`${t.day}T00:00:00Z`), secs: t.secs, seq: i, pnl: t.pnl, mae: t.mae, mfe: t.mfe })),
            })]
          : []),
        db.strategy.update({
          where: { id: s.id },
          data: { backtest: m, validation: v as Prisma.InputJsonValue, tradesCsv: null, daysPerYear: d.daysPerYear ?? 252 },
        }),
      ]);
    }
    revalidatePath("/app", "layout");
    return { name: s.name };
  });
}

// ---------- evidence from stored runs ----------
const attachSchema = z.object({ runId: z.string().min(1).max(40), strategyId: z.string().cuid(), combination: z.number().int().min(1).optional() });

/** Links a stored run to a strategy and copies its numbers over. Nothing here is supplied by the browser but the choice. */
export async function attachRun(input: z.input<typeof attachSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = attachSchema.parse(input);
    const [stored, s] = await Promise.all([
      db.searchRun.findFirst({ where: { id: d.runId, userId }, select: { id: true, summary: true } }),
      db.strategy.findFirst({ where: { id: d.strategyId, userId }, select: { name: true, validation: true, tradesCsv: true, _count: { select: { trades: true } } } }),
    ]);
    if (!stored) throw new EngineError("Run not found");
    if (!s) throw new EngineError("Strategy not found");
    if (s.tradesCsv || s._count.trades) throw new EngineError("That strategy holds an imported trade list, which would no longer match. Attach this run to another strategy.");
    const e = evidenceFromRun(stored, d.combination);
    if ("error" in e) throw new EngineError(e.error);
    // The result is new, so the old checks and judgements about the earlier one do not carry over. Forward results do.
    const forward = ((s.validation ?? {}) as Validation).from?.forward;
    const validation = forward ? { ...e.validation, from: { ...e.validation.from, forward } } : e.validation;
    await db.$transaction([
      db.strategy.update({ where: { id: d.strategyId }, data: { backtest: e.backtest, validation } }),
      db.searchRun.update({ where: { id: stored.id }, data: { strategyId: d.strategyId } }),
    ]);
    revalidatePath("/app", "layout");
    return { name: s.name };
  });
}

// ---------- prop desk ----------
const splitDate = z.iso.date();

export async function monitorStrategy(input: { strategyId: string; cutoff: string | null }) {
  return run(async () => {
    const userId = await requireUserId();
    const { strategyId, cutoff } = z.object({ strategyId: z.string().cuid(), cutoff: splitDate.nullable() }).parse(input);
    const { csv } = await storedTradesCsv(userId, strategyId);
    if (!csv) throw new EngineError("Save a backtest trade list in Import trades first.");
    const forward = cutoff ? null : await db.forwardSnapshot.findFirst({
      where: { strategyId, strategy: { userId } }, select: { tradesCsv: true },
    });
    if (!cutoff && !forward) throw new EngineError("Save a forward trade list in Import trades first.");
    const body = { trades_csv: csv, ...(cutoff ? { cutoff } : { forward_csv: forward!.tradesCsv }) };
    checkDeskSize(body);
    return withEngineSlot(userId, () => engine.monitor(body));
  });
}

const allocationSchema = z.object({
  cutoff: splitDate, budget: finite.positive().max(1e9),
  lists: z.array(z.object({ strategyId: z.string().cuid(), weight: finite.positive().max(100) })).min(1).max(10),
});

export async function sizePortfolio(input: z.input<typeof allocationSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const { cutoff, lists, budget } = allocationSchema.parse(input);
    const strategies = await db.strategy.findMany({
      where: { userId, id: { in: lists.map((l) => l.strategyId) } }, select: { market: true, daysPerYear: true },
    });
    if (strategies.length !== lists.length) throw new EngineError("Select each available strategy only once.");
    const first = strategies[0];
    if (strategies.some((s) => currencyFor(s.market) !== currencyFor(first.market) || s.daysPerYear !== first.daysPerYear))
      throw new EngineError("Use one currency and one trading calendar per portfolio.");
    const body = { cutoff, budget, days_per_year: first.daysPerYear, lists: [] as { trades_csv: string; weight: number }[] };
    for (const item of lists) {
      const { csv } = await storedTradesCsv(userId, item.strategyId);
      if (!csv) throw new EngineError("Missing backtest trade list.");
      body.lists.push({ weight: item.weight, trades_csv: csv });
      checkDeskSize(body);
    }
    return withEngineSlot(userId, () => engine.allocate(body));
  });
}

// ---------- funded lab ----------
export type { PayoutInput, RulesInput };

export async function runFundedLab(input: z.input<typeof fundedSchema>) {
  return run(async () => simulateFunded(await requireUserId(), input));
}

export async function saveRuleSet(name: string, rules: RulesInput) {
  return run(async () => {
    const userId = await requireUserId();
    const n = z.string().trim().min(1).max(80).parse(name);
    const r = rulesSchema.parse(rules);
    const row = await db.ruleSet.upsert({ where: { userId_name: { userId, name: n } }, create: { userId, name: n, rules: r }, update: { rules: r } });
    revalidatePath("/app/funded");
    return row;
  });
}

export async function deleteRuleSet(id: string) {
  return run(async () => {
    const userId = await requireUserId();
    await db.ruleSet.deleteMany({ where: { id, userId } });
    revalidatePath("/app/funded");
    return null;
  });
}

// ---------- validation tools ----------
const DATE_RE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/;
const isCell = (c: string) => c !== "" && Number.isFinite(Number(c));

/** Period by combination matrix. Header lines are skipped; a leading date column is dropped; blanks are never read as 0. */
function parseMatrix(csv: string): number[][] {
  const rows = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(/[,;\t]/).map((c) => c.trim()));
  const dataRows = rows.filter((r) => (DATE_RE.test(r[0]) ? r.slice(1) : r).length > 0 && (DATE_RE.test(r[0]) ? r.slice(1) : r).every(isCell));
  const dated = dataRows.filter((r) => DATE_RE.test(r[0])).length;
  if (dated > 0 && dated !== dataRows.length) throw new EngineError("Some rows start with a date and some do not. Use one layout for every row.");
  const body = dated ? dataRows.map((r) => r.slice(1)) : dataRows;
  const skipped = rows.length - dataRows.length;
  if (skipped > 1) throw new EngineError(`${skipped} rows have a blank or non numeric cell. Fill or remove them; blanks are never read as zero.`);
  if (body.length < 10) throw new EngineError("Need at least 10 numeric rows: one row per period, one column per parameter combination.");
  if (body.length * body[0].length > 2_000_000) throw new EngineError("The matrix is larger than 2,000,000 cells.");
  return body.map((r) => r.map(Number));
}

export async function runPbo(input: { csv: string; n_blocks: number }) {
  return run(async () => {
    const userId = await requireUserId();
    const body = { returns: parseMatrix(z.string().max(20_000_000).parse(input.csv)), n_blocks: z.number().int().min(2).max(20).parse(input.n_blocks) };
    return withEngineSlot(userId, () => engine.pbo(body));
  });
}

export async function runRealityCheck(input: { csv: string; n_boot: number; mean_block: number; periods_per_year: number }) {
  return run(async () => {
    const userId = await requireUserId();
    const body = {
      returns: parseMatrix(z.string().max(20_000_000).parse(input.csv)),
      n_boot: z.number().int().min(100).max(20000).parse(input.n_boot),
      mean_block: finite.min(1).max(250).parse(input.mean_block),
      periods_per_year: z.number().int().min(1).max(366).parse(input.periods_per_year),
    };
    return withEngineSlot(userId, () => engine.realityCheck(body));
  });
}

const robustnessSchema = z.object({
  strategyId: z.string().cuid(),
  test: z.enum(["pbo", "reality_check"]),
  csv: z.string().max(20_000_000),
  n_blocks: z.number().int().min(2).max(20).optional(),
  n_boot: z.number().int().min(100).max(20000).optional(),
  mean_block: finite.min(1).max(250).optional(),
  periods_per_year: z.number().int().min(1).max(366).optional(),
});

/**
 * Adds one computed check to whatever the strategy holds now, not to what it held before the engine ran.
 * Refuses if the backtest was replaced meanwhile, because attaching one resets the checks.
 */
async function addCheck(userId: string, id: string, backtestRun: string | undefined, result: { key: "pbo" | "null"; value: number }, runId: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = await db.strategy.findFirst({ where: { id, userId }, select: { validation: true, updatedAt: true } });
    if (!now) throw new EngineError("Strategy not found");
    const v = (now.validation ?? {}) as Validation;
    if (v.from?.backtest !== backtestRun) throw new EngineError("The strategy's backtest changed while the test ran, so nothing was written to it. The test is in Runs. Save it again if it still applies.");
    const written = await db.strategy.updateMany({
      where: { id, userId, updatedAt: now.updatedAt },
      data: { validation: { ...v, [result.key]: result.value, from: { ...v.from, [result.key]: runId } } },
    });
    if (written.count) return;
  }
  throw new EngineError("The strategy kept changing while saving. The test is in Runs. Try again.");
}

/** Runs the test again on the server, keeps it in the ledger and writes its result to the strategy's check. */
export async function saveRobustness(input: z.input<typeof robustnessSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = robustnessSchema.parse(input);
    const s = await db.strategy.findFirst({ where: { id: d.strategyId, userId }, select: { name: true, validation: true } });
    if (!s) throw new EngineError("Strategy not found");
    const returns = parseMatrix(d.csv);
    const settings = d.test === "pbo" ? { n_blocks: d.n_blocks ?? 16 } : { n_boot: d.n_boot ?? 2000, mean_block: d.mean_block ?? 5, periods_per_year: d.periods_per_year ?? 252 };
    const result = await withEngineSlot(userId, async () => {
      if (d.test === "pbo") {
        const { logits: _logits, ...r } = await engine.pbo({ returns, n_blocks: d.n_blocks ?? 16 });
        return { key: "pbo" as const, value: r.pbo, stored: r };
      }
      const r = await engine.realityCheck({ returns, n_boot: d.n_boot ?? 2000, mean_block: d.mean_block ?? 5, periods_per_year: d.periods_per_year ?? 252 });
      return { key: "null" as const, value: r.sharpe_percentile, stored: r };
    });
    const saved = await db.searchRun.create({
      data: {
        userId, strategyId: d.strategyId, grid: settings, combinations: returns[0].length,
        label: d.test === "pbo" ? "Robustness: PBO" : "Robustness: Reality Check",
        dataset: { source: "pasted return matrix", rows: returns.length, columns: returns[0].length, sha256: createHash("sha256").update(d.csv).digest("hex") },
        summary: { kind: d.test, via: "app", ...result.stored } as object,
      },
      select: { id: true },
    });
    await addCheck(userId, d.strategyId, ((s.validation ?? {}) as Validation).from?.backtest, result, saved.id);
    revalidatePath("/app", "layout");
    return { name: s.name, value: result.value, runId: saved.id };
  });
}

export async function runWalkForward(input: { folds: { is_return: number; is_days: number; oos_return: number; oos_days: number }[] }) {
  return run(async () => {
    await requireUserId();
    const folds = z.array(z.object({ is_return: finite, is_days: z.number().int().positive(), oos_return: finite, oos_days: z.number().int().positive() })).min(1).max(500).parse(input.folds);
    return engine.walkForward({ folds });
  });
}

export async function runCostStress(input: { strategyId: string; capital: number; extra_costs: number[]; days_per_year: 252 | 365 }) {
  return run(async () => {
    const userId = await requireUserId();
    const s = await storedTradesCsv(userId, input.strategyId);
    if (!s.csv) throw new EngineError("That strategy has no stored trade list. Save one in Import trades first.");
    const body = {
      trades_csv: s.csv,
      capital: finite.positive().parse(input.capital),
      extra_costs: z.array(finite).min(1).max(20).parse(input.extra_costs),
      days_per_year: (input.days_per_year === 365 ? 365 : 252) as 252 | 365,
    };
    return withEngineSlot(userId, () => engine.costStress(body));
  });
}

// ---------- backup ----------
export async function exportData() {
  return run(async () => {
    const userId = await requireUserId();
    const [strategies, settings, ruleSets] = await Promise.all([
      db.strategy.findMany({ where: { userId }, include: { ledger: true, forwardSnapshot: true } }),
      db.settings.findUnique({ where: { userId } }),
      db.ruleSet.findMany({ where: { userId } }),
    ]);
    return { version: 1, exportedAt: new Date().toISOString(), strategies, gates: settings?.gates ?? null, ruleSets };
  });
}

// ---------- market data ----------
/** Market data in the lake is shared by every user, so only admins (ADMIN_EMAILS) may write to it. */
async function requireAdmin(message = "Only an admin can add market data. Set ADMIN_EMAILS on the server."): Promise<string> {
  const s = await auth();
  const email = s?.user?.email?.toLowerCase();
  if (!s?.user?.id) throw new Error("Not signed in");
  if (!isAdminEmail(email)) throw new EngineError(message);
  return s.user.id;
}

const keySchema = z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, "Use letters, digits, dot, dash or underscore");
const TF = ["1s", "5s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;

export async function marketCoverage() {
  return run(async () => {
    await requireUserId();
    return (await engine.lakeCoverage()).series;
  });
}

/** Reads the stored series again instead of using the copy kept for a minute. */
export async function refreshHoldings() {
  return run(async () => {
    await requireUserId();
    revalidatePath("/app/data");
  });
}

export async function optionExpiry(input: { market: string; underlying: string; expiry: string }) {
  return run(async () => {
    const userId = await requireUserId();
    const body = {
      market: keySchema.parse(input.market),
      underlying: keySchema.parse(input.underlying),
      expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(input.expiry),
    };
    return withEngineSlot(userId, () => engine.lakeOptionExpiry(body));
  });
}

export async function marketBars(input: { market: string; symbol: string; timeframe: string; start?: string; end?: string; resample_minutes?: number | null }) {
  return run(async () => {
    const userId = await requireUserId();
    const body = {
      market: keySchema.parse(input.market),
      symbol: keySchema.parse(input.symbol),
      timeframe: z.enum(TF).parse(input.timeframe),
      start: input.start ? z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).parse(input.start) : undefined,
      end: input.end ? z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).parse(input.end) : undefined,
      limit: 2000,
      ...(input.resample_minutes ? { resample_minutes: z.number().int().min(1).max(1440).parse(input.resample_minutes) } : {}),
    };
    return withEngineSlot(userId, () => engine.lakeBars(body));
  });
}

const ingestMeta = (input: { market: string; symbol: string; timeframe: string; tz: string; session_cutover?: string }) => ({
  market: keySchema.parse(input.market),
  symbol: keySchema.parse(input.symbol),
  timeframe: z.enum(TF).parse(input.timeframe),
  tz: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/, "Use an IANA zone such as Asia/Kolkata").parse(input.tz),
  ...(input.session_cutover ? { session_cutover: z.string().regex(/^\d{1,2}:\d{2}$/).parse(input.session_cutover) } : {}),
});

/** Small CSVs sent through the app (local development, or a lake on local disk). */
export async function marketIngest(input: { market: string; symbol: string; timeframe: string; tz: string; session_cutover?: string; csv: string }) {
  return run(async () => {
    const userId = await requireAdmin();
    const meta = ingestMeta(input);
    const body = { ...meta, csv: z.string().min(1).max(20_000_000).parse(input.csv) };
    const r = await withIngestLock(`${meta.market}/${meta.symbol}/${meta.timeframe}`, userId, () =>
      withEngineSlot(userId, () => engine.lakeIngest(body)));
    revalidatePath("/app/data");
    return r;
  });
}

/** Step 1 of a direct upload: a short lived URL the browser PUTs the CSV to. */
export async function marketUploadUrl(input: { bytes: number }) {
  return run(async () => {
    const userId = await requireAdmin();
    const bytes = z.number().int().positive().parse(input.bytes);
    if (bytes > MAX_UPLOAD_BYTES) throw new EngineError(`Files up to ${MAX_UPLOAD_BYTES / 1_000_000} MB; split larger files by year.`);
    if (!directUploads()) throw new EngineError("Direct uploads need LAKE_ROOT=s3://... and the S3_ settings on the web app.");
    return presignInboxUpload(userId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64), randomUUID().replace(/-/g, ""));
  });
}

/** Step 2 of a direct upload: the engine reads the uploaded object, merges it into the lake and deletes it. */
export async function marketIngestUpload(input: { key: string; market: string; symbol: string; timeframe: string; tz: string; session_cutover?: string }) {
  return run(async () => {
    const userId = await requireAdmin();
    const owner = userId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    const key0 = String(input.key ?? "");
    let meta;
    try {
      meta = ingestMeta(input);
    } catch (e) {
      if (key0.startsWith(`inbox/${owner}/`)) await deleteInboxObject(key0);
      throw e;
    }
    const key = z.string().regex(new RegExp(`^inbox/${owner}/[A-Za-z0-9_-]{1,64}\\.csv$`), "Upload not found").parse(input.key);
    let r;
    try {
      r = await withIngestLock(`${meta.market}/${meta.symbol}/${meta.timeframe}`, userId, () =>
        withEngineSlot(userId, () => engine.lakeIngestObject({ key, ...meta })));
    } catch (e) {
      // Refused before the engine read it (busy, another ingest running): do not leave the file behind.
      if (!(e instanceof EngineTimeoutError)) await deleteInboxObject(key);
      throw e;
    }
    revalidatePath("/app/data");
    return r;
  });
}

const instrumentSchema = z.object({
  id: z.string().cuid().optional(),
  market: keySchema,
  symbol: keySchema,
  name: text(120),
  assetClass: z.enum(["Index future", "Commodity future", "Equity", "Index option", "Stock option", "Crypto", "FX", "Other"]),
  exchange: text(40),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, "Use a 3 letter currency code"),
  timezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/, "Use an IANA zone such as Asia/Kolkata"),
  sessionCutover: z.string().regex(/^\d{1,2}:\d{2}$/).nullable(),
  tickSize: finite.positive().nullable(),
  pointValue: finite.positive().nullable(),
  lotSize: finite.positive().nullable(),
  costPerContract: finite.min(0).nullable().optional(),
  slippagePoints: finite.min(0).nullable().optional(),
  contracts: finite.positive().nullable().optional(),
  capital: finite.positive().nullable().optional(),
  intrabar: z.enum(["stop_first", "target_first", "skip"]).nullable().optional(),
  costSource: text(2000).optional(),
  notes: text(1000),
});
export type InstrumentInput = z.input<typeof instrumentSchema>;

export async function saveInstrument(input: InstrumentInput) {
  return run(async () => {
    const userId = await requireUserId();
    const { id, ...d } = instrumentSchema.parse(input);
    if (id) {
      const r = await db.instrument.updateMany({ where: { id, userId }, data: d });
      if (!r.count) throw new EngineError("Instrument not found");
    } else {
      await db.instrument.upsert({ where: { userId_market_symbol: { userId, market: d.market, symbol: d.symbol } }, create: { ...d, userId }, update: d });
    }
    revalidatePath("/app/data");
    return null;
  });
}

export async function deleteInstrument(id: string) {
  return run(async () => {
    const userId = await requireUserId();
    await db.instrument.deleteMany({ where: { id, userId } });
    revalidatePath("/app/data");
    return null;
  });
}

// ---------- API keys for the research API and the MCP server ----------
const keyNameSchema = z.string().trim().min(1, "Give the key a name, for example Claude Code on my laptop").max(60);

export async function listApiKeys() {
  return run(async () => {
    const userId = await requireAdmin("Only an admin can use API keys. Set ADMIN_EMAILS on the server.");
    return db.apiKey.findMany({
      where: { userId, revokedAt: null },
      select: { id: true, name: true, prefix: true, createdAt: true, lastUsedAt: true },
      orderBy: { createdAt: "desc" },
    });
  });
}

export async function createApiKey(name: string) {
  return run(async () => {
    const userId = await requireAdmin("Only an admin can make API keys. Set ADMIN_EMAILS on the server.");
    const n = keyNameSchema.parse(name);
    if ((await db.apiKey.count({ where: { userId, revokedAt: null } })) >= 10) throw new EngineError("You have 10 keys. Revoke one first.");
    const k = newKey();
    const row = await db.apiKey.create({ data: { userId, name: n, prefix: k.prefix, hash: k.hash }, select: { id: true, name: true, prefix: true, createdAt: true } });
    // The key itself is returned once and never stored.
    return { ...row, key: k.key };
  });
}

export async function revokeApiKey(id: string) {
  return run(async () => {
    const userId = await requireAdmin("Only an admin can use API keys. Set ADMIN_EMAILS on the server.");
    const r = await db.apiKey.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new EngineError("That key was not found or is already revoked.");
    return { id };
  });
}

const roll = z.number().int().min(5).max(252);
const perfInput = z.object({
  strategyId: z.string().cuid().optional(), csv: z.string().max(2_000_000).optional(),
  capital: finite.min(.01), window: roll, extra: finite.nonnegative(), annual: z.union([z.literal(252), z.literal(365)]),
});

export async function chartPerformance(input: z.input<typeof perfInput>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = perfInput.parse(input);
    const stored = d.strategyId ? await storedTradesCsv(userId, d.strategyId) : null;
    const trades_csv = stored ? stored.csv : d.csv;
    if (!trades_csv) throw new EngineError("Choose an available trade list.");
    return withEngineSlot(userId, () => engine.performanceChart({ trades_csv, capital: d.capital,
      window: d.window, extra: d.extra, days_per_year: stored?.daysPerYear ?? d.annual }));
  });
}

export async function chartRegime(input: { market: string; symbol: string; timeframe: string; start: string; end: string; window: number; days_per_year: number }) {
  return run(async () => {
    const userId = await requireUserId();
    const d = z.object({ market: keySchema, symbol: keySchema, timeframe: z.enum(TF), start: splitDate, end: splitDate,
      window: roll, days_per_year: z.union([z.literal(252), z.literal(365)]) }).parse(input);
    if (d.start >= d.end) throw new EngineError("End must be after start.");
    const series = [d.market, d.symbol, d.timeframe].join("/");
    const lock = await db.oosLock.findUnique({ where: { userId_series: { userId, series } } });
    const check = checkLock(lock?.oosStart.toISOString().slice(0, 10) ?? null, d, series);
    if (!check.ok) throw new EngineError(check.message);
    return withEngineSlot(userId, () => engine.regimeChart(d));
  });
}

const compareInput = z.object({
  plans: z.array(z.string().max(120)).min(1).max(4),
  choices: z.array(z.object({ id: z.string().cuid(), units: z.number().int().min(1).max(1000) })).min(1).max(8),
  cutoff: splitDate, horizon: z.number().int().min(1).max(90), block: z.number().int().min(1).max(10),
  size: finite.positive().max(1e9),
});
export async function compareProp(input: z.input<typeof compareInput>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = compareInput.parse(input);
    const rows = await db.strategy.findMany({
      where: { userId, id: { in: d.choices.map(c => c.id) } }, select: { id: true, name: true, market: true, daysPerYear: true },
    });
    if (rows.length !== d.choices.length || rows.some(s => currencyFor(s.market) !== "USD" || s.daysPerYear !== 252))
      throw new EngineError("Select distinct USD strategies using exchange days.");
    const saved = await db.ruleSet.findMany({ where: { userId, id: { in: d.plans } } });
    const plans = d.plans.map(id => {
      const item = saved.find(s => s.id === id);
      if (item) return { name: item.name, rules: rulesSchema.parse(item.rules), min_day_profit: 0 };
      if (!["ftmo1", "ftmo2", "five1", "five2"].includes(id)) throw new EngineError("Unknown rules.");
      const five = id.startsWith("five");
      const phase = id.slice(-1);
      return { name: (five ? "The5ers High Stakes New" : "FTMO 2-Step Standard") + " · Phase " + phase,
        min_day_profit: five ? .005 * d.size : 0,
        rules: rulesSchema.parse({ size: d.size, target: d.size * (phase === "1" ? .10 : .05), max_drawdown: d.size * .10,
          daily_loss_limit: d.size * .05, drawdown_type: "static", daily_loss_mode: "fail", trailing_lock: null,
          min_days: five ? 3 : 4, max_days: null, eval_fee: 0, activation_fee: 0 }) };
    });
    const lists = [];
    for (const c of d.choices) {
      const csv = (await storedTradesCsv(userId, c.id)).csv;
      if (!csv) throw new EngineError("Missing trade list.");
      lists.push({ name: c.id, trades_csv: csv, contracts: c.units });
    }
    const body = { plans, lists, cutoff: d.cutoff, horizon: d.horizon, block: d.block, days_per_year: 252 };
    checkDeskSize(body);
    const result = await withEngineSlot(userId, () => engine.compare(body));
    return { ...result, plans, strategies: rows, input: d };
  });
}

export async function chartFactors(input: string, cost: number) {
  return run(async () => {
    const userId = await requireUserId();
    const csv = z.string().trim().min(1).max(2_000_000).parse(input);
    const body = { csv, cost: finite.min(0).max(5000).parse(cost) };
    checkDeskSize(body);
    return withEngineSlot(userId, () => engine.factors(body));
  });
}
