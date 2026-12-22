import { describe, expect, it } from "vitest";
import type { StoredSeries } from "../engine";
import { groupHoldings, parseFuture } from "../holdings";

const s = (market: string, symbol: string, timeframe = "1m"): StoredSeries =>
  ({ market, symbol, timeframe, rows: 1, first: "", last: "", sessions: 1, bytes: 10, from_year: 2025, to_year: 2026 });
const o = (underlying: string, expiry: string, market = "nse") => ({ market, underlying, expiry, bytes: 5 });

describe("groupHoldings", () => {
  const groups = groupHoldings({
    series: [s("bse", "SENSEX"), s("bse", "SENSEX_FUT_2026-01-29"), s("cme", "MNQ"), s("nse", "BANKNIFTY"), s("nse", "NIFTY"),
      s("nse", "NIFTYFUT"), s("nse", "NIFTY_FUT_2025-12-30"), s("nse", "NIFTY_FUT_2026-01-27"), s("nse", "NIFTYBEES"), s("nse", "RELIANCE"), s("nse", "RELIANCE", "5m")],
    options: [o("NIFTY", "2025-12-30"), o("NIFTY", "2026-01-06"), o("SENSEX", "2026-01-01", "bse")],
  });
  const shape = Object.fromEntries(groups.map((g) => [g.name, Object.fromEntries(g.kinds.map((k) => [k.label, k.expiries ? k.expiries.map((e) => e.expiry) : k.series.map((x) => x.symbol)]))]));

  it("puts each index's own prices, futures and options under it, newest expiry first", () => {
    expect(groups.map((g) => g.name)).toEqual(["Nifty 50", "Bank Nifty", "Sensex", "Stocks", "CME"]);
    expect(shape["Nifty 50"]).toEqual({ Index: ["NIFTY"], Futures: ["NIFTYFUT", "NIFTY_FUT_2026-01-27", "NIFTY_FUT_2025-12-30"], Options: ["2026-01-06", "2025-12-30"] });
    expect(shape["Bank Nifty"]).toEqual({ Index: ["BANKNIFTY"] });
    expect(shape.Sensex).toEqual({ Index: ["SENSEX"], Futures: ["SENSEX_FUT_2026-01-29"], Options: ["2026-01-01"] });
  });

  it("keeps stocks and other markets apart, and loses nothing", () => {
    expect(shape.Stocks).toEqual({ Stocks: ["NIFTYBEES", "RELIANCE", "RELIANCE"] });
    expect(shape.CME).toEqual({ Series: ["MNQ"] });
    expect(groups.flatMap((g) => g.kinds).reduce((a, k) => a + (k.series ?? k.expiries).length, 0)).toBe(14);
    expect(groups.reduce((a, g) => a + g.bytes, 0)).toBe(11 * 10 + 3 * 5);
  });

  it("describes each group, counting a stock once however many timeframes it has", () => {
    expect(groups.map((g) => g.summary)).toEqual(["index, 3 futures, 2 option expiries", "index", "index, 1 future, 1 option expiry", "2 stocks", "1 series"]);
  });

  it("reads futures names", () => {
    expect(parseFuture("BANKNIFTY_FUT_2026-01-27")).toEqual({ underlying: "BANKNIFTY", expiry: "2026-01-27" });
    expect(parseFuture("SENSEXFUT")).toEqual({ underlying: "SENSEX", expiry: null });
    expect(parseFuture("RELIANCE")).toBeNull();
  });
});
