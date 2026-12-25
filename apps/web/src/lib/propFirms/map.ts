import type { PayoutInput, RulesInput } from "@/lib/fundedRun";
import type { Account, Fees } from "./catalog";

/** A catalog account as the simulator's evaluation rules. Fees not entered count as zero. */
export function engineRules(a: Account, fees: Fees): RulesInput {
  const r = a.rules;
  return {
    // an instant account has no target; the engine skips the evaluation and needs any number above zero
    size: r.size, target: r.target || r.size, max_drawdown: r.max_drawdown, drawdown_type: r.drawdown_type,
    check_open_pnl: true, excursion_order: "worst", consistency_pct: r.consistency_pct ?? null,
    trailing_lock: r.trailing_lock ?? null, daily_loss_limit: r.daily_loss_limit ?? null, daily_loss_mode: r.daily_loss_mode ?? "cap",
    min_days: r.min_days ?? 0, max_days: r.max_days ?? null, phase2_target: r.phase2_target ?? null,
    size_tiers: r.size_tiers, eval_fee: fees.eval_fee ?? 0, activation_fee: fees.activation_fee ?? 0, monthly_fee: fees.monthly_fee ?? 0,
  };
}

/** The funded account's rules, or null when they were not read. Fields left empty copy the evaluation's. */
export function enginePayout(a: Account): PayoutInput | null {
  const p = a.payout;
  if (!p) return null;
  return {
    size: p.size ?? null, max_drawdown: p.max_drawdown ?? null, drawdown_type: p.drawdown_type ?? null,
    trailing_lock: p.trailing_lock ?? null, daily_loss_limit: p.daily_loss_limit ?? null, size_tiers: p.size_tiers ?? null,
    horizon_days: 60, min_days_between: p.min_days_between ?? 0, buffer: p.buffer ?? 0, min_payout: p.min_payout ?? 0,
    max_payout: p.max_payout ?? null, profit_split: p.profit_split, max_payouts: p.max_payouts ?? null,
    close_after_max_payouts: p.close_after_max_payouts ?? false, consistency_pct: p.consistency_pct ?? null,
    n_accounts: 10000, min_winning_days: p.min_winning_days ?? 0, winning_day_min: p.winning_day_min ?? 0,
    min_cycle_profit: p.min_cycle_profit ?? 0, payout_fraction: p.payout_fraction ?? null,
    cycle_multiple: p.cycle_multiple ?? null, max_payout_steps: p.max_payout_steps ?? null,
    after_payout_floor: p.after_payout_floor ?? null,
    min_cycle_profit_steps: p.min_cycle_profit_steps ?? null, consistency_steps: p.consistency_steps ?? null,
  };
}

/** "Profit so far" and "room left before the account fails" as the simulator's balance and threshold. */
export function engineStart(a: Account, at: { profit: number; room: number; used_days: number; traded_days: number; best_day: number } | null) {
  if (!at) return null;
  const balance = a.rules.size + at.profit;
  return { balance, threshold: balance - at.room, used_days: at.used_days, traded_days: at.traded_days, best_day: at.best_day };
}
