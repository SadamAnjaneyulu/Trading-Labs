import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { modelView } from "../agentHistory";
import { deskAnswer, guard, FROM_RUNS } from "../answer";
import { HIDDEN } from "../blind";
import { whyFailed } from "../checks";

const metrics = { total_trades: 903, win_rate: 33.11, profit_factor: 0.92, sharpe: -0.46, return_pct: -8.93, max_drawdown_pct: 17.1, trades_per_day: 0.99, net_pnl: -36731 };
const failed = {
  steps: [{ key: "backtest", status: "fail", checks: [{ name: "profit_factor", op: ">", limit: 1, value: 0.92, status: "fail" }] }, { key: "lookahead", status: "not_run", checks: [] }],
  report: { metrics, dsr: null, n_trials: 1 }, execution: { contracts: 1, cost_per_contract: 50 }, in_sample: { first: "2021-12-28", last: "2025-06-25" }, params: { range_bars: 3 },
};
const step = { tool: "test_idea", args: { symbol: "NQ" }, ok: true, result: failed, runId: "r1" };
const row = (content: string, note = "", tested = false) => ({ role: "assistant", content, note, tested });

describe("the model never sees a result", () => {
  it("drops an answer that carried results from what the model is sent, and keeps the run id", () => {
    const note = "\n\n[App note, not shown to the user. Tools used for this answer:\ntest_idea {} (run id r1)]";
    for (const r of [row(`${FROM_RUNS}\n\n903 trades`, note, true), row("Sharpe was 1.33.", "", false), row("The run is below.", "\nget_research_run {} (run id r1)")]) {
      const sent = modelView(r);
      expect(sent.startsWith(HIDDEN)).toBe(true);
      expect(sent).toBe(HIDDEN + r.note);
    }
  });

  it("keeps a question, a card and the user's own words", () => {
    expect(modelView(row("Which bar size?"))).toBe("Which bar size?");
    expect(modelView(row("Check the card.", "\ntest_idea {} card drafted, not run"))).toContain("Check the card.");
    expect(modelView({ role: "user", content: "make the target 3", note: "", tested: false })).toBe("make the target 3");
  });

  it("throws away whatever the model wrote after a result, and says why it failed", () => {
    const text = guard("It failed, so add a volatility filter.", [step], [], []);
    expect(text).not.toContain("volatility filter");
    expect(text).toContain("Why it failed (Backtest)");
    expect(text).toContain("Profit factor: 0.92 (needs above 1)");
    expect(deskAnswer([{ ...step, tool: "time_of_day_profile" }])).toBeNull();
  });

  it("says when commissions, not the trades, made the loss", () => {
    expect(whyFailed(failed as never)[0]).toContain("Before commissions it made 8,419");
    expect(whyFailed({ ...failed, execution: { cost_per_contract: 5 } } as never)[0]).toContain("loses money even before commissions");
  });
});
