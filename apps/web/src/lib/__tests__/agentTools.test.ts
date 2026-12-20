import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: async (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/engine", () => ({ engine: {} }));
import { summariseForModel } from "../agentTools";
import type { BacktestResult } from "../engine";

const row = (range_bars: number, trades: number) => ({
  params: { range_bars, direction: "both", stop_type: "range", stop_value: 0, target_type: "r", target_value: 2, intraday: true },
  metrics: { total_trades: trades, win_rate: 40, profit_factor: 1.2345, sharpe: 0.5, return_pct: 3, max_drawdown_pct: 2, trades_per_day: 0.9 },
  exit_reasons: {}, ambiguous_bars: 0,
});

describe("summariseForModel", () => {
  it("lists only the gridded parameters and caps the rows", () => {
    const r: BacktestResult = {
      template: "opening_range_breakout", combinations: 30, bars: 1000, sessions: 20, first_session: "2025-01-02", last_session: "2025-01-31",
      execution: { point_value: 2, contracts: 1, cost_per_contract: 1, slippage_points: 0.25, intrabar: "stop_first", capital: 10000 },
      rows: Array.from({ length: 30 }, (_, i) => row(i + 1, 10 + i)), trades: null,
    };
    const s = summariseForModel(r);
    expect(s).toContain("1. range_bars=1 | trades 10 win 40% pf 1.23");
    expect(s).toContain("5 more rows are in the table on the page.");
    expect(s).not.toContain("26.");
    expect(s).toContain('"direction":"both"');
  });
});
