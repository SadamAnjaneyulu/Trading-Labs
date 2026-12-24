import "server-only";
import { z } from "zod";
import { checkDeskSize } from "@/lib/deskTrades";
import { engine, EngineError } from "@/lib/engine";
import { listSchema, loadLists, simulateFunded } from "@/lib/fundedRun";
import { withEngineSlot } from "@/lib/slots";
import { accountById, firmById } from "./catalog";
import { engineRules, enginePayout, engineStart } from "./map";

const finite = z.number().finite();
const fee = finite.min(0).nullable();

export const accountRunSchema = z.object({
  accountId: z.string().max(80),
  lists: z.array(listSchema).min(1).max(4),
  fees: z.object({ eval_fee: fee, activation_fee: fee, monthly_fee: fee }),
  start: z.object({
    profit: finite, room: finite.positive(),
    used_days: z.number().int().min(0).max(1000), traded_days: z.number().int().min(0).max(1000), best_day: finite.min(0),
  }).nullable(),
  oos_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export type AccountRunInput = z.input<typeof accountRunSchema>;

async function prepare(userId: string, input: AccountRunInput) {
  const d = accountRunSchema.parse(input);
  const account = accountById(d.accountId);
  if (!account) throw new EngineError("That firm account is not in the list.");
  const { lists, currency } = await loadLists(userId, d.lists);
  if (d.lists.some((l) => l.strategyId) && currency !== "USD")
    throw new EngineError("These accounts are in US dollars. Use strategies on US futures, or paste a US dollar trade list.");
  return { d, account, lists };
}

/** The whole evaluation from a fresh account, and the funded account after it where its rules are known. */
export async function simulateAccount(userId: string, input: AccountRunInput) {
  const { d, account } = await prepare(userId, input);
  return simulateFunded(userId, {
    lists: d.lists, rules: engineRules(account, d.fees), payout: enginePayout(account), n_sims: 10000, seed: 1, block: 1,
    oos_start: d.oos_start, days_per_year: 252, open_pnl_if_available: true,
    label: `${firmById(account.firm)?.name} ${account.plan} ${account.size}`,
  });
}

/** Every mix of the chosen lists, from where the account stands. */
export async function pickToday(userId: string, input: AccountRunInput) {
  const { d, account, lists } = await prepare(userId, input);
  const body = {
    lists, rules: engineRules(account, d.fees), start: engineStart(account, d.start),
    n_sims: 5000, seed: 1, block: 1, days_per_year: 252, open_pnl_if_available: true,
  };
  checkDeskSize(body);
  return withEngineSlot(userId, () => engine.today(body));
}
