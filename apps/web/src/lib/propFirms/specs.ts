/** Where on each firm's pages a rule can be read by the daily check. Only tables seen on the pages are listed. */
import type { Account } from "./catalog";
import type { Field, Lookup } from "./reader";

export type Spec = {
  url: string;
  accounts: (a: Account) => boolean;
  fields: Partial<Record<Field, RegExp>>;
  where?: Pick<Lookup, "column" | "row" | "before">;
};

const en = (host: string, id: string) => `https://${host}/en/articles/${id}`;
const plan = (firm: string, name: string) => (a: Account) => a.firm === firm && a.plan === name;

const MFF = en("help.myfundedfutures.com", "11802636-traders-evaluation-simplified");
const MFF_FIELDS = {
  target: /^profit target/i, max_drawdown: /^maximum loss limit/i, daily_loss_limit: /^daily loss limit/i,
  consistency_pct: /^consistency/i, min_days: /^minimum trading days/i, minis: /^max contract/i,
};
const FN_PRICES = en("helpfutures.fundednext.com", "17228899-what-are-the-available-account-sizes-and-their-prices-in-fundednext-futures");
const TRADEDAY = "https://tradeday.com/rules-and-fees";

export const SPECS: Spec[] = [
  {
    url: en("help.topstep.com", "8284197-trading-combine-parameters"),
    accounts: (a) => a.firm === "topstep" && a.id.startsWith("topstep-combine"),
    fields: { target: /^profit target/i, max_drawdown: /^maximum loss limit/i, consistency_pct: /^consistency target/i, min_days: /^minimum trading days/i, minis: /^maximum position size/i },
  },
  { url: MFF, accounts: plan("mffu", "Rapid"), fields: MFF_FIELDS, where: { column: /^rapid \$/i } },
  { url: MFF, accounts: plan("mffu", "Rapid EOD"), fields: MFF_FIELDS, where: { column: /^rapid eod/i } },
  { url: MFF, accounts: plan("mffu", "Builder"), fields: MFF_FIELDS, where: { column: /^builder plan/i } },
  { url: MFF, accounts: plan("mffu", "Pro"), fields: MFF_FIELDS, where: { column: /^pro \$/i } },
  {
    url: en("support.lucidtrading.com", "12890029-lucidpro-evaluation-account"), accounts: plan("lucid", "LucidPro"),
    fields: { target: /^profit target/i, max_drawdown: /^max loss/i, daily_loss_limit: /^daily loss/i, minis: /^max size/i },
  },
  { url: en("support.lucidtrading.com", "12945815-lucidflex-drawdown"), accounts: plan("lucid", "LucidFlex"), fields: { max_drawdown: /^mll amount/i } },
  { url: FN_PRICES, accounts: plan("fundednext", "Flex"), fields: { eval_fee: /^base price/i }, where: { row: /flex/i } },
  { url: FN_PRICES, accounts: plan("fundednext", "Direct"), fields: { eval_fee: /^base price/i }, where: { row: /direct/i } },
  { url: FN_PRICES, accounts: plan("fundednext", "Rapid Daily"), fields: { eval_fee: /^base price/i }, where: { before: /rapid daily\W*$/i } },
  { url: FN_PRICES, accounts: plan("fundednext", "Rapid Pro"), fields: { eval_fee: /^base price/i }, where: { before: /rapid pro\W*$/i } },
  {
    url: en("help.alpha-futures.com", "15838742-direct-account-overview"), accounts: plan("alpha", "Direct"),
    fields: { max_drawdown: /^maximum loss/i, daily_loss_limit: /^daily loss/i, eval_fee: /^one time fee/i, minis: /^max position/i },
    where: { column: /direct/i },
  },
  {
    url: TRADEDAY, accounts: (a) => a.firm === "tradeday",
    fields: { target: /^profit target/i, max_drawdown: /^maximum trailing drawdown/i },
  },
  { url: TRADEDAY, accounts: plan("tradeday", "Quick Pay, intraday"), fields: { eval_fee: /price/i }, where: { row: /quick pay.*intraday/i } },
  { url: TRADEDAY, accounts: plan("tradeday", "Quick Pay, end of day"), fields: { eval_fee: /price/i }, where: { row: /quick pay.*end of day/i } },
  { url: TRADEDAY, accounts: plan("tradeday", "Fast Pass"), fields: { eval_fee: /price/i }, where: { row: /fast pass/i } },
];
