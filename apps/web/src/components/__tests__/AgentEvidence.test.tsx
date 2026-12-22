// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EquityCharts } from "../ResultCharts";
import { BacktestRunTable } from "../BacktestRunTable";
import type { BacktestResult } from "@/lib/engine";

afterEach(cleanup);

it("draws profit and drawdown from the trades, and nothing without them", () => {
  const { container } = render(<EquityCharts trades={null} capital={1000} />);
  expect(container.innerHTML).toBe("");
  render(<EquityCharts capital={1000} trades={[{ exit_ts: "2026-01-01T10:00:00Z", pnl: 100 }, { exit_ts: "2026-01-02T10:00:00Z", pnl: -55 }]} total={4} />);
  expect(screen.getByText("Profit and loss, after costs")).toBeTruthy();
  expect(screen.getByText("Drawdown")).toBeTruthy();
  expect(screen.getByText(/Only 2 of 4 trades/)).toBeTruthy();
});

it("labels a backtest curve that stops at the engine's trade cap", () => {
  const metrics = { total_trades: 7000, win_rate: 50, profit_factor: 1, sharpe: 0, return_pct: 0, max_drawdown_pct: 0, trades_per_day: 1 };
  render(<BacktestRunTable r={{ template: "gap", combinations: 1, bars: 10, sessions: 2, first_session: "a", last_session: "b",
    execution: { point_value: 1, contracts: 1, cost_per_contract: 0, slippage_points: 0, intrabar: "skip", capital: 1000 },
    rows: [{ params: { gap_pct: 1 }, metrics, exit_reasons: {}, ambiguous_bars: 0 }],
    trades: [{ entry_ts: "2026-01-01T09:00:00Z", exit_ts: "2026-01-01T10:00:00Z", side: "long", entry: 1, exit: 2, reason: "target", pnl: 1 }] } as unknown as BacktestResult} />);
  expect(screen.getByText(/Only 1 of 7000 trades/)).toBeTruthy();
});
