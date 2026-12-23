import "server-only";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { checkDeskSize, storedTradesCsv } from "@/lib/deskTrades";
import { engine, EngineError } from "@/lib/engine";
import { currencyFor } from "@/lib/propDesk";
import { withEngineSlot } from "@/lib/slots";

/** One prop sim, used by the Prop sim page and by the research agent. */
const finite = z.number().finite();

export const rulesSchema = z.object({
  size: finite.positive(),
  target: finite.positive(),
  max_drawdown: finite.positive(),
  drawdown_type: z.enum(["eod", "intraday", "static"]),
  check_open_pnl: z.boolean().default(false),
  excursion_order: z.enum(["worst", "best"]).default("worst"),
  consistency_pct: finite.gt(0).max(100).nullable().default(null),
  trailing_lock: finite.positive().nullable(),
  daily_loss_limit: finite.positive().nullable(),
  daily_loss_mode: z.enum(["cap", "fail"]),
  min_days: z.number().int().min(0).max(1000),
  max_days: z.number().int().min(1).max(1000).nullable(),
  eval_fee: finite.min(0),
  activation_fee: finite.min(0),
  monthly_fee: finite.min(0).default(0),
});
export type RulesInput = z.input<typeof rulesSchema>;

const payoutSchema = z.object({
  size: finite.positive().nullable(),
  max_drawdown: finite.positive().nullable(),
  drawdown_type: z.enum(["eod", "intraday", "static"]).nullable(),
  trailing_lock: finite.positive().nullable(),
  daily_loss_limit: finite.positive().nullable(),
  horizon_days: z.number().int().min(1).max(1000),
  min_days_between: z.number().int().min(0).max(1000),
  buffer: finite.min(0),
  min_payout: finite.min(0),
  max_payout: finite.positive().nullable(),
  profit_split: finite.gt(0).max(1),
  max_payouts: z.number().int().min(1).max(1000).nullable(),
  close_after_max_payouts: z.boolean(),
  consistency_pct: finite.gt(0).max(100).nullable(),
  n_accounts: z.number().int().min(100).max(100_000),
});
export type PayoutInput = z.input<typeof payoutSchema>;

export const fundedSchema = z.object({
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
  payout: payoutSchema.nullable().optional(),
});

export async function simulateFunded(userId: string, input: z.input<typeof fundedSchema>) {
  const { label, ...d } = fundedSchema.parse(input);
  // Lists that point at a saved strategy load its stored trade list server side.
  const ids = [...new Set(d.lists.flatMap((l) => (l.strategyId ? [l.strategyId] : [])))];
  const markets = await db.strategy.findMany({ where: { userId, id: { in: ids } }, select: { market: true } });
  if (new Set(markets.map((s) => currencyFor(s.market))).size > 1)
    throw new EngineError("Use one currency per simulation.");
  const stored = new Map<string, string | null>();
  for (const id of ids) stored.set(id, (await storedTradesCsv(userId, id)).csv);
  const used = new Map<string, number>();
  const lists = d.lists.map((l) => {
    const csv = l.strategyId ? stored.get(l.strategyId) : l.trades_csv;
    if (!csv) throw new EngineError(`"${l.name}" has no trade list`);
    const k = (used.get(l.name) ?? 0) + 1; // keep names unique so every result row is its own
    used.set(l.name, k);
    return { name: k > 1 ? `${l.name} (${k})` : l.name, contracts: l.contracts, trades_csv: csv };
  });
  const { payout, ...rest } = d;
  const body = { ...rest, lists, ...(payout ? { payout } : {}) };
  checkDeskSize(body);
  const res = await withEngineSlot(userId, () => engine.funded(body));
  await db.fundedRun.create({
    data: {
      userId,
      label: label ?? "",
      input: { currency: currencyFor(markets[0]?.market ?? ""), days_per_year: d.days_per_year, payout: payout ?? null, rules: d.rules, n_sims: d.n_sims, seed: d.seed, block: d.block, oos_start: d.oos_start, lists: lists.map((l) => ({ name: l.name, contracts: l.contracts })) },
      result: res as unknown as Prisma.InputJsonValue,
    },
  });
  // keep the 50 most recent runs per user
  const old = await db.fundedRun.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, skip: 50, select: { id: true } });
  if (old.length) await db.fundedRun.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  return res;
}
