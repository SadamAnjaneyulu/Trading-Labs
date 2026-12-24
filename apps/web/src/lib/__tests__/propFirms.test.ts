import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fundedSchema, rulesSchema } from "@/lib/fundedRun";
import { ACCOUNTS, FIRMS } from "@/lib/propFirms/catalog";
import { enginePayout, engineRules, engineStart } from "@/lib/propFirms/map";
import { difference, pageNumbers } from "@/lib/propFirms/pageNumbers";

const NO_FEES = { eval_fee: null, activation_fee: null, monthly_fee: null };

describe("prop firm catalog", () => {
  it("has one of each account id, a known firm, and sources for every firm", () => {
    expect(new Set(ACCOUNTS.map((a) => a.id)).size).toBe(ACCOUNTS.length);
    for (const a of ACCOUNTS) expect(FIRMS.map((f) => f.id)).toContain(a.firm);
    for (const f of FIRMS) {
      expect(f.sources.length).toBeGreaterThan(0);
      expect(ACCOUNTS.some((a) => a.firm === f.id)).toBe(true);
    }
  });

  it("gives the simulator rules it accepts for every account", () => {
    for (const a of ACCOUNTS) {
      const rules = engineRules(a, a.fees);
      expect(() => rulesSchema.parse(rules), a.id).not.toThrow();
      expect(() => fundedSchema.shape.payout.parse(enginePayout(a)), a.id).not.toThrow();
      expect(rules.max_drawdown, a.id).toBeLessThan(rules.size);
    }
  });

  it("has instant accounts that skip the evaluation and carry payout rules", () => {
    const instant = ACCOUNTS.filter((a) => a.instant);
    expect(new Set(instant.map((a) => a.firm))).toEqual(new Set(["lucid", "tradeify", "fundednext", "alpha"]));
    for (const a of instant) expect(a.payout, a.id).not.toBeNull();
    for (const a of ACCOUNTS) if (!a.instant) expect(a.rules.target, a.id).toBeGreaterThan(0);
  });

  it("keeps each plan's daily limit: kind, and where it stops", () => {
    const get = (id: string) => ACCOUNTS.find((a) => a.id === id)!;
    expect(engineRules(get("tpt-eod-50K"), NO_FEES).daily_loss_mode).toBe("fail_below_start");
    expect(engineRules(get("earn2trade-tcp-50K"), NO_FEES).daily_loss_mode).toBe("fail");
    expect(get("lucid-pro-50K").rules.daily_loss_limit).toBe(1200);
    expect(get("lucid-pro-50K").payout?.size_tiers).toEqual([{ from_profit: 0, minis: 4, daily_loss_limit: 1200 }, { from_profit: 2100, minis: 4, daily_loss_limit: 50000 }]);
    expect(get("bulenox-eod-50K").rules.size_tiers).toEqual([
      { from_profit: 0, minis: 2, daily_loss_limit: 1100 }, { from_profit: 1500, minis: 4, daily_loss_limit: 1100 },
      { from_profit: 2500, minis: 4, daily_loss_limit: 50000 }, { from_profit: 4000, minis: 7, daily_loss_limit: 50000 },
    ]);
  });

  it("turns profit and room into the balance and threshold", () => {
    const a = ACCOUNTS.find((x) => x.id === "topstep-combine-50K")!;
    expect(engineStart(a, { profit: 800, room: 1500, used_days: 3, traded_days: 3, best_day: 500 }))
      .toEqual({ balance: 50800, threshold: 49300, used_days: 3, traded_days: 3, best_day: 500 });
    expect(engineStart(a, null)).toBeNull();
    expect(engineRules(a, NO_FEES).eval_fee).toBe(0);
  });
});

describe("rule page numbers", () => {
  const page = (dll: string) => `<html><script>var x="$9,999"</script><p>Profit target &#36;3,000</p><p>Daily loss limit ${dll}, 50% rule, 5 minis, 2 trading days</p></html>`;

  it("reads amounts and limits, not scripts", () => {
    expect(pageNumbers(page("$1,000"))).toEqual(["$1000", "$3000", "2tradingdays", "5minis", "50%"].sort());
  });

  it("names what changed", () => {
    const before = pageNumbers(page("$1,000")), after = pageNumbers(page("$1,200"));
    expect(difference(after, before)).toEqual(["$1200"]);
    expect(difference(before, after)).toEqual(["$1000"]);
    expect(difference(before, before)).toEqual([]);
  });
});
