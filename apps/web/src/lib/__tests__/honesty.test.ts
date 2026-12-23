import { describe, expect, it } from "vitest";
import { summariseExpiry, summariseHonesty } from "../research/format";
import { TOOL_SPECS, toolJsonSchema } from "../research/specs";
import type { HonestyResult } from "../engine";

const m = (t: number) => ({ total_trades: t, win_rate: 50, profit_factor: 1.4, sharpe: 1.1, return_pct: 4, max_drawdown_pct: 2, trades_per_day: 1 });
const ex = { point_value: 2, contracts: 1, cost_per_contract: 1, slippage_points: 0.25, intrabar: "stop_first" as const, capital: 10000 };
const base = { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "time_slot" as const, params: { entry_time: "09:20" }, execution: ex };

describe("honesty_checks", () => {
  it("needs the in sample end and the confirmation start, and takes one version only", () => {
    const req = (toolJsonSchema("honesty_checks") as { required: string[] }).required;
    expect(req).toEqual(expect.arrayContaining(["template", "params", "execution", "is_end", "confirm_start"]));
    expect(TOOL_SPECS.honesty_checks.input.safeParse({ ...base, is_end: "2024-12-31" }).success).toBe(false);
    expect(TOOL_SPECS.honesty_checks.input.safeParse({ ...base, is_end: "2024-12-31", confirm_start: "2024-01-01" }).success).toBe(true);
    expect(TOOL_SPECS.honesty_checks.input.safeParse({ ...base, params: { hold_bars: [1, 2] }, is_end: "2024-12-31", confirm_start: "2024-01-01" }).success).toBe(false);
  });

  it("summarises every check with the seven metrics", () => {
    const era = (e: "development" | "confirmation") => ({ era: e, first: "2023-01-02", last: "2023-12-29", sessions: 240, metrics: m(100), t_stat: 2.1,
      random: { runs: 200, t_median: 0.1, t_95th: 1.7, t_min: -2.9, t_max: 3.1, p_value: 0.03 } });
    const r: HonestyResult = {
      template: "time_slot", params: { entry_time: "09:20" }, held_back_read: false,
      in_sample: { first: "2023-01-02", last: "2024-12-31", sessions: 490, is_end: "2024-12-31" }, metrics: m(200),
      fill_stress: { trigger_fill: m(200), next_open_fill: m(200), stop_exits: 40, return_change_pct: -1.5, profit_factor_change: -0.2, return_kept: 0.6, note: "" },
      era_split: { confirm_start: "2024-01-01", runs: 200, seed: 0, alpha: 0.05, eras: [era("development"), era("confirmation")], status: "pass", reason: "ok", random_rule: "" },
      month_stability: { months: [{ month: "2023-01", trades: 9, pnl: 120, win_rate: 55 }], months_traded: 24, positive_months_pct: 62.5, longest_losing_run_months: 3, note: "" },
      expiry_audit: { index: "NIFTY", first: "2023-01-02", last: "2024-12-31", eras: [{ name: "nifty_thursday", first: "2020-01-01", last: "2025-08-31", weekly_expiry: "thursday", monthly_expiry: "last Thursday" }],
        not_covered: [], mixed_weekdays: false, status: "pass", reason: "One expiry weekday across the whole span." },
      execution: ex, fingerprint: { engine: "x", data: { sha256: "", rows: 0, first: null, last: null } },
    };
    const s = summariseHonesty(r, "run1");
    expect(s).toContain("Held back days not read. Run id run1.");
    expect(s).toContain("1. Fill stress (40 stop exits)");
    expect(s).toContain("return kept 60%");
    expect(s).toContain("2. Era split at 2024-01-01, 200 random runs, alpha 0.05: pass.");
    expect(s).toContain("p 0.03");
    expect(s).toContain("62.5% positive, longest losing run 3 months");
    expect(s).toContain("2023-01 | 9 | 120 | 55");
    expect(s).toContain("4. NIFTY expiry eras");
    expect(s).toContain("trades 200 win 50% pf 1.4 sharpe 1.1 ret 4% dd 2% tpd 1");
  });

  it("names the moved expiry days", () => {
    const s = summariseExpiry({ index: "NIFTY", first: "2025-08-01", last: "2025-09-30", mixed_weekdays: true, status: "refused", reason: "changes meaning",
      eras: [], not_covered: [], expiries: { weekly: ["2025-08-27"], monthly: [], moved: [{ nominal: "2025-08-28", session: "2025-08-27" }], unplaced: [] } });
    expect(s).toContain("refused. changes meaning");
    expect(s).toContain("2025-08-28 to 2025-08-27");
  });
});
