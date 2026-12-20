"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError } from "@/lib/engine";
import { GATES, MARKETS, STAGE_IDS } from "@/lib/constants";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * Engine calls are heavy, so each user may have at most two in flight on this server instance.
 * For several instances, move this to a shared store such as Redis.
 */
const inFlight = new Map<string, number>();
const MAX_ENGINE_CALLS_PER_USER = 2;

async function withEngineSlot<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const n = inFlight.get(userId) ?? 0;
  if (n >= MAX_ENGINE_CALLS_PER_USER) throw new EngineError("Two runs are already in progress. Wait for one to finish.");
  inFlight.set(userId, n + 1);
  try {
    return await fn();
  } finally {
    const left = (inFlight.get(userId) ?? 1) - 1;
    if (left <= 0) inFlight.delete(userId);
    else inFlight.set(userId, left);
  }
}

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof EngineError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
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
    const { id, ...d } = strategySchema.parse(input);
    if (id) {
      const r = await db.strategy.updateMany({ where: { id, userId }, data: d });
      if (r.count === 0) throw new EngineError("Strategy not found");
      revalidatePath("/app", "layout");
      return { id };
    }
    if ((await db.strategy.count({ where: { userId } })) >= 1000) throw new EngineError("You have reached 1,000 strategies. Delete some to add more.");
    const s = await db.strategy.create({ data: { ...d, userId } });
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
  metrics: deskSchema,
  tradesCsv: z.string().max(2_000_000).optional(),
  dsr: finite.nullable().optional(),
  top5: finite.nullable().optional(),
  trials: z.number().int().min(1).optional(),
});

export async function saveLabResult(input: z.input<typeof labSaveSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const d = labSaveSchema.parse(input);
    const s = await db.strategy.findFirst({ where: { id: d.strategyId, userId } });
    if (!s) throw new EngineError("Strategy not found");
    const m = d.metrics;
    if (d.as === "forward") {
      const prev = (s.forward ?? {}) as { since?: string };
      await db.strategy.update({ where: { id: s.id }, data: { forward: { ...m, since: prev.since ?? m.since } } });
    } else {
      // A new backtest replaces the evidence that was computed from the old trade list, even when the
      // new value is empty, so the gates never grade a new backtest on old numbers.
      const v = { ...((s.validation ?? {}) as object) } as Record<string, unknown>;
      v.dsr = d.dsr ?? null;
      v.top5 = d.top5 ?? null;
      v.trials = d.trials ?? null;
      await db.strategy.update({
        where: { id: s.id },
        data: { backtest: m, validation: v as Prisma.InputJsonValue, tradesCsv: d.tradesCsv ?? null },
      });
    }
    revalidatePath("/app", "layout");
    return { name: s.name };
  });
}

// ---------- funded lab ----------
const rulesSchema = z.object({
  size: finite.positive(),
  target: finite.positive(),
  max_drawdown: finite.positive(),
  drawdown_type: z.enum(["eod", "static"]),
  trailing_lock: finite.positive().nullable(),
  daily_loss_limit: finite.positive().nullable(),
  daily_loss_mode: z.enum(["cap", "fail"]),
  min_days: z.number().int().min(0).max(1000),
  max_days: z.number().int().min(1).max(1000).nullable(),
  eval_fee: finite.min(0),
  activation_fee: finite.min(0),
});
export type RulesInput = z.input<typeof rulesSchema>;

const fundedSchema = z.object({
  lists: z
    .array(z.object({ name: z.string().trim().min(1).max(120), contracts: finite.positive().max(1000), trades_csv: z.string().max(2_000_000).optional(), strategyId: z.string().cuid().optional() }))
    .min(1)
    .max(10),
  rules: rulesSchema,
  n_sims: z.number().int().min(100).max(100_000),
  seed: z.number().int().min(0).max(4294967295),
  block: z.number().int().min(1).max(60),
  oos_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  days_per_year: z.union([z.literal(252), z.literal(365)]),
  label: z.string().max(120).optional(),
});

export async function runFundedLab(input: z.input<typeof fundedSchema>) {
  return run(async () => {
    const userId = await requireUserId();
    const { label, ...d } = fundedSchema.parse(input);
    // Lists that point at a saved strategy load its stored trade list server side.
    const ids = d.lists.flatMap((l) => (l.strategyId ? [l.strategyId] : []));
    const stored = ids.length
      ? new Map((await db.strategy.findMany({ where: { userId, id: { in: ids } }, select: { id: true, tradesCsv: true } })).map((s) => [s.id, s.tradesCsv]))
      : new Map<string, string | null>();
    const used = new Map<string, number>();
    const lists = d.lists.map((l) => {
      const csv = l.strategyId ? stored.get(l.strategyId) : l.trades_csv;
      if (!csv) throw new EngineError(`"${l.name}" has no trade list`);
      const k = (used.get(l.name) ?? 0) + 1; // keep names unique so every result row is its own
      used.set(l.name, k);
      return { name: k > 1 ? `${l.name} (${k})` : l.name, contracts: l.contracts, trades_csv: csv };
    });
    const res = await withEngineSlot(userId, () => engine.funded({ ...d, lists }));
    await db.fundedRun.create({
      data: {
        userId,
        label: label ?? "",
        input: { rules: d.rules, n_sims: d.n_sims, seed: d.seed, block: d.block, oos_start: d.oos_start, lists: lists.map((l) => ({ name: l.name, contracts: l.contracts })) },
        result: res as unknown as Prisma.InputJsonValue,
      },
    });
    // keep the 50 most recent runs per user
    const old = await db.fundedRun.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, skip: 50, select: { id: true } });
    if (old.length) await db.fundedRun.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return res;
  });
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
    const s = await db.strategy.findFirst({ where: { id: input.strategyId, userId }, select: { tradesCsv: true } });
    if (!s?.tradesCsv) throw new EngineError("That strategy has no stored trade list. Save one from Metrics lab first.");
    const body = {
      trades_csv: s.tradesCsv,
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
      db.strategy.findMany({ where: { userId }, include: { ledger: true } }),
      db.settings.findUnique({ where: { userId } }),
      db.ruleSet.findMany({ where: { userId } }),
    ]);
    return { version: 1, exportedAt: new Date().toISOString(), strategies, gates: settings?.gates ?? null, ruleSets };
  });
}
