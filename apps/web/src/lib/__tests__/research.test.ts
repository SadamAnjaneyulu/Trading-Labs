import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: async (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/engine", () => ({ engine: {}, EngineError: class extends Error {} }));
vi.mock("@/lib/codeRunner", () => ({ runPythonStrategy: async () => ({}) }));
import { barsToCsv } from "../research/tools";
import { oosNote, pageStoredRows, seven, summariseBacktest, summariseProfile, summariseValidation } from "../research/format";
import { TOOL_NAMES, TOOL_SPECS, toolJsonSchema } from "../research/specs";
import { TOOLS } from "../agent";
import type { BacktestResult, TimeProfileResult, ValidateResult } from "../engine";

const m = (t: number) => ({ total_trades: t, win_rate: 40, profit_factor: 1.2345, sharpe: 0.5, return_pct: 3, max_drawdown_pct: 2, trades_per_day: 0.9 });
const params = (range_bars: number) => ({ range_bars, direction: "both", stop_type: "range", stop_value: 0, target_type: "r", target_value: 2, intraday: true });
const ex = { point_value: 2, contracts: 1, cost_per_contract: 1, slippage_points: 0.25, intrabar: "stop_first" as const, capital: 10000 };

describe("summaries", () => {
  it("lists only the gridded parameters and pages the rows in grid order", () => {
    const r: BacktestResult = {
      template: "opening_range_breakout", combinations: 30, bars: 1000, sessions: 20, first_session: "2025-01-02", last_session: "2025-01-31",
      execution: ex, rows: Array.from({ length: 30 }, (_, i) => ({ params: params(i + 1), metrics: m(10 + i), exit_reasons: {}, ambiguous_bars: 0 })), trades: null,
    };
    const s = summariseBacktest(r, { offset: 0, limit: 25 }, "run1");
    expect(s).toContain("1. range_bars=1 | trades 10 win 40% pf 1.23");
    expect(s).toContain("Rows 1 to 25 of 30. More with get_research_run id run1, offset 25.");
    expect(s).not.toContain("26.");
    expect(s).toContain('"direction":"both"');
  });

  it("puts in and out of sample side by side and flags a reused out of sample window", () => {
    const r = {
      template: "ma_cross", combinations: 2, bars: 100, execution: ex,
      in_sample: { first: "2024-01-02", last: "2024-06-28", sessions: 125 }, out_of_sample: { first: "2024-07-01", last: "2024-12-31", sessions: 128 },
      deflated_sharpe: { n_trials: 2, trial_sharpe_sd_annual: 0.4, null_best_sharpe_annual: 0.23 },
      pbo: { pbo: 0.5, n_splits: 70, n_strategies: 2, n_blocks: 8, median_oos_rank: 0.5, prob_oos_loss: 0.4 },
      rows: [1, 2].map((f) => ({ params: { fast: f, slow: 20 }, in_sample: m(50), out_of_sample: m(20), dsr: 0.61, psr: 0.7, ambiguous_bars: 0 })),
    } as unknown as ValidateResult;
    const fresh = summariseValidation(r, { looksBefore: 0 });
    expect(fresh).toContain("First look at this out of sample window");
    expect(fresh).toContain("1. fast=1 | IS trades 50");
    expect(fresh).toContain("| OOS trades 20");
    expect(fresh).toContain("PBO 0.5 over 70 splits");
    const reused = summariseValidation(r, { looksBefore: 3 });
    expect(reused).toContain("CONTAMINATED OOS: this out of sample window on this series was looked at 3 times before.");
    expect(oosNote({ looksBefore: 1 })).toContain("1 time before");
  });

  it("says plainly when no time bucket beats chance", () => {
    const r: TimeProfileResult = {
      group: "time_of_day", bucket_minutes: 5, tz: "America/Chicago", return_kind: "bar", fdr_alpha: 0.05, tests: 2, sessions: 100,
      first_session: "2024-01-02", last_session: "2024-06-01", is_end: null, flagged_in_sample: 0, flagged_and_held_out_of_sample: null,
      buckets: ["08:30", "08:35"].map((b) => ({ bucket: b, in_sample: { n: 100, mean_bps: 0.5, sd_bps: 10, t_stat: 0.5, p_value: 0.6, hit_rate: 51, q_value: 0.6 }, out_of_sample: null, flagged: false, small_sample: false })),
    };
    const s = summariseProfile(r);
    expect(s).toContain("No bucket passes the false discovery rate of 0.05");
    expect(s).toContain("08:30 | 100 | 0.5 | 0.5 | 0.6 | 51 | - | -");
  });

  it("pages stored rows from the ledger", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ params: { fast: i, slow: 20 }, metrics: m(i + 1) }));
    const s = pageStoredRows(rows, { offset: 2, limit: 2 }, "abc");
    expect(s).toContain("3. fast=2 | trades 3");
    expect(s).toContain("Rows 3 to 4 of 5. More with get_research_run id abc, offset 4.");
    expect(seven(m(0))).toBe("no trades");
  });
});

describe("tool specs", () => {
  it("gives every tool an object schema, and requires every result changing choice", () => {
    for (const n of TOOL_NAMES) {
      const s = toolJsonSchema(n);
      expect(s.type).toBe("object");
      expect(s.$schema).toBeUndefined();
    }
    const v = toolJsonSchema("validate_strategy") as { required: string[]; properties: Record<string, { required?: string[] }> };
    expect(v.required).toEqual(expect.arrayContaining(["market", "symbol", "timeframe", "template", "params", "execution", "is_end"]));
    expect(v.properties.execution.required).toEqual(expect.arrayContaining(["point_value", "contracts", "cost_per_contract", "slippage_points", "intrabar", "capital"]));
    const p = toolJsonSchema("time_of_day_profile") as { required: string[] };
    expect(p.required).toEqual(expect.arrayContaining(["tz", "group", "bucket_minutes", "return_kind", "fdr_alpha"]));
  });

  it("rejects a validation without an in sample end date", () => {
    const r = TOOL_SPECS.validate_strategy.input.safeParse({ market: "cme", symbol: "MNQ", timeframe: "5m", template: "gap", params: {}, execution: ex });
    expect(r.success).toBe(false);
  });

  it("gives the in app agent the research tools", () => {
    expect(TOOLS.map((t) => t.function.name)).toEqual(expect.arrayContaining(["validate_strategy", "time_of_day_profile", "run_backtest"]));
  });
});

describe("barsToCsv", () => {
  it("writes the columns the sandbox harness reads, in order", () => {
    const csv = barsToCsv({
      rows: 2, truncated: false,
      columns: { ts: ["2025-01-02T14:30:00+00:00", "2025-01-02T14:31:00+00:00"], session_date: ["2025-01-02", "2025-01-02"],
        open: [1, 2], high: [2, 3], low: [0.5, 1.5], close: [1.5, 2.5], volume: [10, 20], open_interest: [null, null] },
    });
    expect(csv.split("\n")).toEqual([
      "ts,session_date,open,high,low,close,volume",
      "2025-01-02T14:30:00+00:00,2025-01-02,1,2,0.5,1.5,10",
      "2025-01-02T14:31:00+00:00,2025-01-02,2,3,1.5,2.5,20",
    ]);
  });
});
