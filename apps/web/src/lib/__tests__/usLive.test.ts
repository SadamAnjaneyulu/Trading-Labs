import { describe, expect, it } from "vitest";
import { sessionInstrument } from "../live/sessionBars";
import { alpacaPlan, joinFeeds, lastSession, parseAlpaca, parseYahoo, regular, SIP_LAG_MS, usInstrument, yahooPlan } from "../live/usLive";
import { parseInstrument } from "../markets";

const at = (iso: string) => Date.parse(iso);
const bar = (iso: string, close = 100, volume?: number) => ({ at: at(iso), open: close, high: close + 1, low: close - 1, close, ...(volume ? { volume } : {}) });

describe("live US instruments", () => {
  it("accepts the listed indices and plain tickers only", () => {
    expect(usInstrument("index", "SPX")).toEqual({ venue: "us", product: "index", symbol: "SPX" });
    expect(usInstrument("index", "AAPL")).toBeNull();
    expect(usInstrument("stock", "BRK.B")).toMatchObject({ symbol: "BRK.B" });
    expect(usInstrument("stock", "aapl")).toBeNull();
    expect(usInstrument("stock", "TOOLONG")).toBeNull();
  });

  it("is read from the query without a date or market, and stored series still need both", () => {
    expect(sessionInstrument(new URLSearchParams("venue=us&product=stock&symbol=NVDA"))).toEqual({ venue: "us", product: "stock", symbol: "NVDA" });
    expect(sessionInstrument(new URLSearchParams("venue=us&product=index&symbol=NDX&date=2026-12-24"))).toBeNull();
    expect(sessionInstrument(new URLSearchParams("venue=us&product=future&symbol=ES&date=2026-12-24"))).toMatchObject({ market: "cme" });
  });

  it("opens a typed ticker from the address", () => {
    expect(parseInstrument("us:AMD")).toEqual({ venue: "us", symbol: "AMD", label: "AMD", us: "stock" });
    expect(parseInstrument("us:SPX")).toMatchObject({ us: "index", label: "S&P 500" });
    expect(parseInstrument("us:future")).toMatchObject({ symbol: "future" });
    expect(parseInstrument("us:amd")).toBeNull();
  });
});

describe("regular hours", () => {
  it("follows New York daylight saving", () => {
    expect(regular(at("2026-07-01T13:30:00Z"))).toBe(true);   // 09:30 EDT
    expect(regular(at("2026-07-01T13:29:00Z"))).toBe(false);
    expect(regular(at("2026-07-01T19:59:00Z"))).toBe(true);   // 15:59 EDT
    expect(regular(at("2026-07-01T20:00:00Z"))).toBe(false);
    expect(regular(at("2026-12-24T14:30:00Z"))).toBe(true);   // 09:30 EST
    expect(regular(at("2026-12-24T13:30:00Z"))).toBe(false);
  });

  it("keeps the finished bars of the newest session", () => {
    const rows = [bar("2026-12-23T20:59:00Z"), bar("2026-12-24T14:29:00Z"), bar("2026-12-24T14:30:00Z"), bar("2026-12-24T14:31:00Z"), bar("2026-12-24T14:32:00Z")];
    expect(lastSession(rows, at("2026-12-24T14:32:30Z")).map((b) => b.at)).toEqual([at("2026-12-24T14:30:00Z"), at("2026-12-24T14:31:00Z")]);
    // Before today's open the last session is the one shown.
    expect(lastSession(rows.slice(0, 2), at("2026-12-24T14:00:00Z")).map((b) => b.at)).toEqual([at("2026-12-23T20:59:00Z")]);
  });
});

describe("Yahoo replies", () => {
  it("reads bars and the newest price, and drops index volume and empty minutes", () => {
    const t = [at("2026-12-24T14:30:00Z"), at("2026-12-24T14:31:00Z"), at("2026-12-24T14:32:00Z")].map((x) => x / 1000);
    const body = { chart: { result: [{ meta: { regularMarketPrice: 7430.9, regularMarketTime: t[2] }, timestamp: t,
      indicators: { quote: [{ open: [1, null, 3], high: [2, null, 4], low: [0.5, null, 2.5], close: [1.5, null, 3.5], volume: [9, 9, 9] }] } }] } };
    const { bars, quote } = parseYahoo(body);
    expect(bars).toEqual([{ at: t[0] * 1000, open: 1, high: 2, low: 0.5, close: 1.5 }, { at: t[2] * 1000, open: 3, high: 4, low: 2.5, close: 3.5 }]);
    expect(quote).toEqual({ price: 7430.9, at: t[2] * 1000 });
    expect(parseYahoo(null)).toEqual({ bars: [], quote: undefined });
  });

  it("asks for the finest bars each reach allows", () => {
    expect([1, 3, 5, 15, 30, 60, 240, 1440, 10080].map(yahooPlan)).toEqual([
      ["1m", "8d"], ["1m", "8d"], ["5m", "60d"], ["5m", "60d"], ["30m", "60d"], ["60m", "730d"], ["60m", "730d"], ["1d", "10y"], ["1wk", "10y"],
    ]);
    expect(alpacaPlan(15)).toEqual(["5Min", 60]);
    expect(alpacaPlan(60)).toEqual(["30Min", 365]);
    expect(alpacaPlan(10080)).toEqual(["1Week", 0]);
  });
});

describe("Alpaca replies", () => {
  it("reads bars and the next page", () => {
    const body = { bars: [{ t: "2026-12-24T14:30:00Z", o: 10, h: 11, l: 9, c: 10.5, v: 500 }, { t: "bad", o: 1, h: 1, l: 1, c: 1 }], next_page_token: "abc" };
    expect(parseAlpaca(body)).toEqual({ bars: [{ at: at("2026-12-24T14:30:00Z"), open: 10, high: 11, low: 9, close: 10.5, volume: 500 }], next: "abc" });
    expect(parseAlpaca(body, true).bars[0].volume).toBeUndefined();
    expect(parseAlpaca({ bars: null })).toEqual({ bars: [], next: undefined });
  });

  it("uses SIP before the cut and IEX after it", () => {
    const cut = at("2026-12-24T15:00:00Z");
    const sip = [bar("2026-12-24T14:59:00Z", 100, 9000), bar("2026-12-24T15:00:00Z", 101, 9000)];
    const iex = [bar("2026-12-24T14:59:00Z", 99), bar("2026-12-24T15:00:00Z", 102), bar("2026-12-24T15:01:00Z", 103)];
    expect(joinFeeds(sip, iex, cut).map((b) => [b.close, b.volume])).toEqual([[100, 9000], [102, undefined], [103, undefined]]);
    expect(SIP_LAG_MS).toBe(16 * 60_000);
  });
});
