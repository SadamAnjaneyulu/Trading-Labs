/** Applies the values the daily check has changed on top of the catalog. Used on the server and in the browser. */
import type { Account } from "./catalog";
import type { Field } from "./reader";

export type RuleValue = { accountId: string; field: Field; base: number; value: number | null; changedAt: string | null };

/** The catalog's value for a field, or null when the field cannot be followed for this account. */
export function catalogValue(a: Account, field: Field): number | null {
  const r = a.rules;
  if (field === "eval_fee") return a.fees.eval_fee || null;
  if (field === "minis") return r.size_tiers.length === 1 ? r.size_tiers[0]!.minis : null;
  if (field === "target") return r.target || null;
  if (field === "max_drawdown") return r.max_drawdown;
  return r[field] ?? 0;
}

export function withChanges(accounts: Account[], values: RuleValue[]): Account[] {
  return accounts.map((a) => {
    const mine = values.filter((v) => v.accountId === a.id && v.value != null && catalogValue(a, v.field) === v.base);
    if (!mine.length) return a;
    const rules = { ...a.rules }, fees = { ...a.fees };
    for (const { field, value } of mine) {
      const v = value!;
      if (field === "eval_fee") fees.eval_fee = v;
      else if (field === "minis") rules.size_tiers = [{ ...rules.size_tiers[0]!, minis: v }];
      else if (field === "target") rules.target = v;
      else if (field === "max_drawdown") rules.max_drawdown = v;
      else rules[field] = v || undefined;
    }
    return { ...a, rules, fees };
  });
}
