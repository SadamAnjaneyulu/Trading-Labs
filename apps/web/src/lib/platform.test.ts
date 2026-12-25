import { describe, expect, it } from "vitest";
import { checkIn, connected, root, sameMarket, strategyFromRun, versions } from "./platform";

const params = { gap_pct: 0.1, mode: "follow", direction: "both", stop_type: "points", stop_value: 10, target_type: "none", target_value: 0, intraday: true };
const run = (request: Record<string, unknown> = {}, rows: Record<string, unknown>[] = [{ params }]) => ({
  id: "r1",
  dataset: { request: { market: "cme", symbol: "NQ", timeframe: "1m", resample_minutes: 5, template: "gap", params: {}, ...request } },
  summary: { kind: "backtest", rows },
});

describe("strategyFromRun", () => {
  it("copies the tested rules, bar size and the full futures day", () => {
    const got = strategyFromRun(run());
    expect(got).toMatchObject({ ok: true, spec: { template: "gap", bar_minutes: 5, params, session: { tz: "America/Chicago", open: "17:00", close: "16:00" } } });
  });

  it("uses the test's own hours", () => {
    const got = strategyFromRun(run({ hours: "09:30-16:00 America/New_York" }));
    expect(got.ok && got.spec.session).toEqual({ tz: "America/New_York", open: "09:30", close: "16:00" });
  });

  it("takes the chosen version of a grid", () => {
    const grid = run({}, [{ params }, { params: { ...params, gap_pct: 0.5 } }]);
    expect(versions(grid)).toBe(2);
    const got = strategyFromRun(grid, 2);
    expect(got.ok && got.spec.params.gap_pct).toBe(0.5);
    expect(strategyFromRun(grid, 3).ok).toBe(false);
  });

  it.each([
    [{ market: "nse" }, "US futures"],
    [{ template: undefined, code: "def signals(): pass" }, "code"],
    [{ timeframe: "1d", resample_minutes: undefined }, "shorter than a day"],
    [{ hours: "morning" }, "cannot be read"],
  ])("refuses %o", (change, reason) => {
    const got = strategyFromRun(run(change));
    expect(got.ok).toBe(false);
    expect(!got.ok && got.reason).toContain(reason);
  });

  it("refuses a strategy that holds overnight", () => {
    const got = strategyFromRun(run({}, [{ params: { ...params, intraday: false } }]));
    expect(!got.ok && got.reason).toContain("close the same day");
  });
});

describe("contract names", () => {
  it.each([["MNQ 03-27", "NQ"], ["MNQH7", "NQ"], ["M2KH7", "RTY"], ["ESZ6", "ES"], ["YM 03-27", "YM"]])("%s is %s", (name, market) => {
    expect(root(name)).toBe(market);
  });

  it("only runs a test on its own market", () => {
    expect(sameMarket("NQ_RAW", "MNQ 03-27")).toBe(true);
    expect(sameMarket("ES", "MNQ 03-27")).toBe(false);
  });
});

describe("check in", () => {
  const body = { name: "pc", platform: "ninjatrader", account: "Sim101", instrument: "MNQ 03-27", status: { state: "waiting", contracts: 1, daily_loss: 200, run_from_site: true } };

  it("accepts a connector's report and refuses anything extra", () => {
    expect(checkIn.safeParse(body).success).toBe(true);
    expect(checkIn.safeParse({ ...body, api_key: "x" }).success).toBe(false);
    expect(checkIn.safeParse({ ...body, platform: "other" }).success).toBe(false);
  });

  it("takes MetaTrader's tested market, and Quantower, from their reports", () => {
    const mt5 = { ...body, platform: "mt5", instrument: "NAS100", status: { ...body.status, market: "NQ" } };
    const got = checkIn.safeParse(mt5);
    expect(got.success && sameMarket("NQ", got.data.status.market ?? got.data.instrument)).toBe(true);
    expect(checkIn.safeParse({ ...body, platform: "quantower" }).success).toBe(true);
  });

  it("calls a computer connected only while it keeps checking in", () => {
    const now = Date.now();
    expect(connected(new Date(now - 5_000), now)).toBe(true);
    expect(connected(new Date(now - 60_000), now)).toBe(false);
    expect(connected(null, now)).toBe(false);
  });
});
