import type { BacktestRequest } from "./engine";

export const demoSeries = { market: "demo", symbol: "TL-ORB-V1", timeframe: "5m" } as const;
export const demoKey = `${demoSeries.market}/${demoSeries.symbol}/${demoSeries.timeframe}`;
export const demoName = "Demo · Opening range breakout";
export const demoDates = { first: "2025-01-06", inEnd: "2025-09-12", holdout: "2025-09-15", last: "2025-12-05" };
export const demoExecution = {
  point_value: 5, contracts: 1, cost_per_contract: 2, slippage_points: 0.25,
  intrabar: "stop_first", capital: 50_000, days_per_year: 252,
} as const;

export const demoBacktest: BacktestRequest = {
  ...demoSeries,
  start: demoDates.first,
  end: "2025-09-13",
  template: "opening_range_breakout",
  params: { range_bars: 6, direction: "both", stop_type: "points", stop_value: 10, target_type: "points", target_value: 20, intraday: true },
  execution: demoExecution,
};

export const demoPrompt = "On demo/TL-ORB-V1/5m, test the first close outside the 30-minute opening range, long or short. Enter at the next bar's open, once per session. Use a 10-point stop, a 20-point target and exit by the session close. Use $50,000 capital, $5 per point, one contract, $2 round trip, 0.25 points of slippage per market fill and stop first on ambiguous bars. Backtest Jan 6 through Sep 12, 2025, with the end bound Sep 13 at midnight UTC. Keep Sep 15 through Dec 5 reserved for validation. Report the result after costs.";

export const demoEvaluation = {
  size: 50_000, target: 2_000, max_drawdown: 1_500, drawdown_type: "eod",
  daily_loss_limit: 800, daily_loss_mode: "fail", min_days: 5, max_days: 30,
  trailing_lock: null, eval_fee: 0, activation_fee: 0,
} as const;
