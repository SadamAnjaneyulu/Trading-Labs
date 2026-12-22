// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EquityCharts } from "../ResultCharts";

afterEach(cleanup);

it("draws profit and drawdown from the trades, and nothing without them", () => {
  const { container } = render(<EquityCharts trades={null} capital={1000} />);
  expect(container.innerHTML).toBe("");
  render(<EquityCharts capital={1000} trades={[{ exit_ts: "2026-01-01T10:00:00Z", pnl: 100 }, { exit_ts: "2026-01-02T10:00:00Z", pnl: -55 }]} total={4} />);
  expect(screen.getByText("Profit and loss, after costs")).toBeTruthy();
  expect(screen.getByText("Drawdown")).toBeTruthy();
  expect(screen.getByText(/Only 2 of 4 trades/)).toBeTruthy();
});
