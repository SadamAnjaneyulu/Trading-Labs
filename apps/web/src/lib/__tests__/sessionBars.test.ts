import { afterEach, describe, expect, it, vi } from "vitest";
import { historyBars, sessionBars, sessionInstrument, storedDays, storedSessionBars } from "../live/sessionBars";

const day = "2026-06-26";
const login = { appKey: "test-key", sessionToken: "test-session" };
const fromQuery = (query: string) => sessionInstrument(new URLSearchParams(query));
const provider = (query: string) => {
  const instrument = fromQuery(query);
  if (!instrument || instrument.venue === "us") throw new Error("Expected a live provider instrument");
  return instrument;
};
const india = (symbol: string) => provider(`venue=india&product=cash&symbol=${symbol}`);
const crypto = (product: string, symbol: string, expiry?: string) =>
  provider(`venue=crypto&product=${product}&symbol=${symbol}${expiry ? `&expiry=${expiry}` : ""}`);
const candle = (datetime: string, close: string | number = "102") =>
  ({ datetime, open: "100", high: "103", low: "99", close });

afterEach(() => vi.unstubAllGlobals());

describe("session bar instrument validation", () => {
  it("accepts Breeze stock short codes and the four index futures", () => {
    expect(india("RELIND")).toEqual({ venue: "india", product: "cash", symbol: "RELIND" });
    for (const symbol of ["NIFTY", "CNXBAN", "BSESEN", "NIFFIN"]) {
      expect(fromQuery(`venue=india&product=future&symbol=${symbol}&expiry=${day}`)).toEqual({
        venue: "india", product: "future", symbol, expiry: day,
      });
    }
  });

  it("rejects incompatible products, bad expiries, duplicates and invalid symbols", () => {
    for (const query of [
      "venue=india&product=spot&symbol=NIFTY", "venue=crypto&product=cash&symbol=BTC",
      "venue=india&product=future&symbol=NIFTY", "venue=crypto&product=future&symbol=BTC&expiry=2026-02-30",
      `venue=india&product=future&symbol=RELIND&expiry=${day}`, `venue=crypto&product=perp&symbol=BTC&expiry=${day}`,
      "venue=crypto&product=spot&symbol=BTC&symbol=ETH", "venue=crypto&product=spot&symbol=BTC%2FUSDT",
    ]) {
      expect(fromQuery(query)).toBeNull();
    }
  });
});

describe("Breeze session bars", () => {
  it("interprets exchange timestamps as IST and keeps only sorted, unique closed session candles", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ Status: 200, Success: [
      candle(`${day} 09:17:00`),
      candle(`${day} 09:16:00`),
      candle(`${day} 09:15:00`),
      candle(`${day} 09:14:00`),
      candle(`${day} 09:16:00`, 101),
      candle(`${day} 09:15:00`, "invalid"),
      candle("2026-06-25 15:29:00"),
    ] }));
    vi.stubGlobal("fetch", fetch);
    const result = await sessionBars(india("RELIND"), login, Date.parse(`${day}T09:17:59+05:30`));
    expect(result).toEqual({
      source: "ICICI Breeze",
      bars: [
        { at: Date.parse(`${day}T03:45:00Z`), open: 100, high: 103, low: 99, close: 102 },
        { at: Date.parse(`${day}T03:46:00Z`), open: 100, high: 103, low: 99, close: 101 },
      ],
    });
    const [url, opts] = fetch.mock.calls[0];
    expect(url).toContain("https://breezeapi.icicidirect.com/api/v2/historicalcharts?");
    expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({
      from_date: `${day}T00:00:00.000Z`, stock_code: "RELIND", exch_code: "NSE", product_type: "cash",
    });
    expect(opts).toMatchObject({ headers: { apikey: login.appKey, "X-SessionToken": login.sessionToken }, redirect: "error" });
  });

  it("uses the selected Sensex futures expiry and excludes bars from 15:30 onward", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ Success: [candle(`${day} 15:29:00`), candle(`${day} 15:30:00`)] }));
    vi.stubGlobal("fetch", fetch);
    const instrument = provider(`venue=india&product=future&symbol=BSESEN&expiry=${day}`);
    const result = await sessionBars(instrument, login, Date.parse(`${day}T18:00:00+05:30`));
    expect(result.bars.map((row) => row.at)).toEqual([Date.parse(`${day}T09:59:00Z`)]);
    expect(Object.fromEntries(new URL(fetch.mock.calls[0][0]).searchParams)).toMatchObject({
      exch_code: "BFO", stock_code: "BSESEN", product_type: "futures", expiry_date: `${day}T07:00:00.000Z`,
    });
  });

  it("omits the upstream error text when Breeze rejects the session", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ Error: `Invalid session ${login.sessionToken}`, Status: 401 }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    await expect(sessionBars(india("NIFTY"), login, Date.parse(`${day}T10:00:00+05:30`))).rejects.toMatchObject({
      login: true, message: "Log in to ICICI on the Brokers page to load session bars.",
    });
  });
});

describe("stored US session bars", () => {
  const instrument = (date: string) => {
    const stored = fromQuery(`venue=us&product=future&symbol=ES&date=${date}`);
    if (stored?.venue !== "us") throw new Error("Expected a stored US instrument");
    return stored;
  };

  it("requires an actual date and restricts selection to named US markets", () => {
    expect(instrument(day)).toMatchObject({ market: "cme", symbol: "ES" });
    expect(fromQuery(`venue=us&product=cash&symbol=BRK.B&market=nyse&date=${day}`)).toMatchObject({ market: "nyse", symbol: "BRK.B" });
    expect(fromQuery("venue=us&product=future&symbol=ES")).toBeNull();
    expect(fromQuery(`venue=us&product=future&symbol=ES&market=binance&date=${day}`)).toBeNull();
  });

  it("uses New York daylight time and filters out of session, incomplete and future bars", async () => {
    const stored = instrument(day);
    const times = ["13:29", "13:30", "13:31", "13:32", "13:33", "13:34"];
    const read = vi.fn().mockResolvedValue({ columns: {
      ts: times.map((time) => `${day}T${time}:00Z`), session_date: [day, day, "2026-06-27", day, day, day],
      open: times.map(() => 100), high: times.map(() => 103), low: times.map(() => 99), close: times.map(() => 102),
    } });
    const result = await storedSessionBars(stored, read, Date.parse(`${day}T13:33:44Z`));
    expect(read).toHaveBeenCalledWith({
      market: "cme", symbol: "ES", timeframe: "1m", start: `${day}T13:30:00.000Z`, end: `${day}T13:33:00.000Z`, limit: 1800,
    });
    expect(result.bars.map((bar) => bar.at)).toEqual([Date.parse(`${day}T13:30:00Z`), Date.parse(`${day}T13:32:00Z`)]);
  });

  it("uses standard time for a winter session and excludes its closing boundary", async () => {
    const date = "2026-01-05";
    const read = vi.fn().mockResolvedValue({ columns: {} });
    await storedSessionBars(instrument(date), read, Date.parse("2026-01-06T00:00:00Z"));
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ start: `${date}T14:30:00.000Z`, end: `${date}T21:00:00.000Z` }));
    await storedSessionBars(instrument(day), read, Date.parse("2026-01-06T00:00:00Z"));
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("Binance session bars", () => {
  const start = Date.parse(`${day}T00:00:00Z`);
  const now = Date.parse(`${day}T23:59:45Z`);
  const minute = 60_000;
  const row = (at: number) => [at, "100", "103", "99", "102"];

  it("paginates spot bars across the 1,000-row limit and excludes the open candle", async () => {
    const boundary = start + 1000 * minute;
    const current = start + 1439 * minute;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json([row(start), row(boundary - minute)]))
      .mockResolvedValueOnce(Response.json([row(boundary), row(current - minute), row(current)]));
    vi.stubGlobal("fetch", fetch);
    const result = await sessionBars(crypto("spot", "BTC"), undefined, now);
    expect(result.bars.map((bar) => bar.at)).toEqual([start, boundary - minute, boundary, current - minute]);
    expect(fetch.mock.calls.map(([url]) => {
      const parsed = new URL(url);
      return [parsed.origin, ...["symbol", "startTime", "endTime", "limit"].map((key) => parsed.searchParams.get(key))];
    })).toEqual([
      ["https://data-api.binance.vision", "BTCUSDT", String(start), String(boundary - 1), "1000"],
      ["https://data-api.binance.vision", "BTCUSDT", String(boundary), String(current - 1), "439"],
    ]);
  });

  it.each([
    ["perp", "ETH", undefined, "https://fapi.binance.com/fapi/v1/klines", "ETHUSDT"],
    ["future", "BTC", day, "https://dapi.binance.com/dapi/v1/klines", "BTCUSD_260626"],
    ["future", "BTCUSDT", day, "https://fapi.binance.com/fapi/v1/klines", "BTCUSDT_260626"],
  ])("selects the %s endpoint for %s and fits a day in one request", async (product, symbol, expiry, endpoint, pair) => {
    const fetch = vi.fn().mockResolvedValue(Response.json([row(start)]));
    vi.stubGlobal("fetch", fetch);
    const result = await sessionBars(crypto(product, symbol, expiry), undefined, now);
    expect(result.bars).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe(endpoint);
    expect(url.searchParams.get("symbol")).toBe(pair);
    expect(url.searchParams.get("limit")).toBe("1439");
  });
});

describe("when today has no bars", () => {
  it("reads the last session that has them, passing over the weekend", async () => {
    // Saturday just after midnight in India: Friday is read, today is not asked for.
    const fetch = vi.fn().mockImplementation(async () => Response.json({ Status: 200, Success: [candle(`${day} 09:15:00`)] }));
    vi.stubGlobal("fetch", fetch);
    const result = await sessionBars(india("TATSTE"), login, Date.parse("2026-06-27T00:09:00+05:30"));
    expect(result.bars).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("from_date")).toBe(`${day}T00:00:00.000Z`);
  });

  it("steps back over a holiday and gives up after about a week", async () => {
    const fetch = vi.fn().mockImplementation(async (url: string) =>
      Response.json({ Status: 200, Success: url.includes("from_date=2026-06-24") ? [candle("2026-06-24 09:15:00")] : [] }));
    vi.stubGlobal("fetch", fetch);
    expect((await sessionBars(india("TATSTE"), login, Date.parse("2026-06-26T08:00:00+05:30"))).bars).toHaveLength(1);
    fetch.mockImplementation(async () => Response.json({ Status: 200, Success: [] }));
    expect((await sessionBars(india("TATSTE"), login, Date.parse("2026-06-26T12:00:00+05:30"))).bars).toEqual([]);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(10);
  });
});

describe("past bars for the chart", () => {
  it("asks Binance for the chosen timeframe and keeps the bar still forming", async () => {
    const at = Date.parse(`${day}T00:00:00Z`);
    const fetch = vi.fn().mockResolvedValue(Response.json([[at, "100", "103", "99", "102"]]));
    vi.stubGlobal("fetch", fetch);
    const result = await historyBars(crypto("spot", "BTC"), 10080, undefined, 3);
    expect(result.bars).toEqual([{ at, open: 100, high: 103, low: 99, close: 102 }]);
    expect(Object.fromEntries(new URL(fetch.mock.calls[0][0]).searchParams)).toEqual({ symbol: "BTCUSDT", interval: "1w", limit: "3" });
  });

  it("splits Breeze minute bars into calls under 1,000 candles and dates daily bars in India", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ Status: 200, Success: [candle(`${day} 00:00:00`), candle(`${day} 09:15:00`)] }));
    vi.stubGlobal("fetch", fetch);
    const now = Date.parse(`${day}T12:00:00+05:30`);
    const minute = await historyBars(india("TATSTE"), 1, login, 1000, now);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(minute.bars.map((b) => b.at)).toEqual([Date.parse(`${day}T09:15:00+05:30`)]);
    fetch.mockClear();
    const daily = await historyBars(india("TATSTE"), 1440, login, 1000, now);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("interval")).toBe("1day");
    expect(daily.bars.map((b) => b.at)).toEqual([Date.parse(`${day}T00:00:00+05:30`)]);
  });
});

describe("stored Indian sessions", () => {
  it("reads one minute bars in cash hours before the day, resampled to the bar size", async () => {
    const read = vi.fn(async () => ({
      rows: 3, truncated: false, columns: {
        ts: ["2026-12-23T03:45:00+00:00", "2026-12-23T03:50:00+00:00", "2026-12-24T18:30:00+00:00"],
        open: [100, 101, 102], high: [102, 103, 104], low: [99, 100, 101], close: [101, 102, 103], volume: [0, 0, 0],
      },
    }));
    const result = await storedDays("nse", "NIFTY", 5, "2026-12-25", 75, read);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({
      market: "nse", symbol: "NIFTY", timeframe: "1m", resample_minutes: 5, hours: "09:15-15:30 Asia/Kolkata",
      end: "2026-12-24T18:30:00.000Z",
    }));
    expect(result.bars.map((b) => b.at)).toEqual([Date.parse("2026-12-23T03:45:00Z"), Date.parse("2026-12-23T03:50:00Z")]);
    await storedDays("nse", "NIFTY", 1, "2026-12-25", 75, read);
    expect(read).toHaveBeenLastCalledWith(expect.not.objectContaining({ resample_minutes: expect.anything() }));
  });
});

describe("paged crypto history", () => {
  it("reads older runs of bars back from now and joins them", async () => {
    const now = Date.parse("2026-12-25T12:00:00Z"), urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      const end = Number(new URL(url).searchParams.get("endTime") ?? now);
      return new Response(JSON.stringify([[end - 300_000 - (end % 300_000), "100", "102", "99", "101", "5"]]));
    }));
    const result = await historyBars(crypto("spot", "BTC"), 5, undefined, 1000, now, 3);
    expect(urls).toHaveLength(3);
    expect(urls.map((u) => new URL(u).searchParams.get("endTime"))).toEqual([null, String(now - 300_000_000 - 1), String(now - 600_000_000 - 1)]);
    expect(result.bars).toHaveLength(3);
    expect(result.bars[0].at).toBeLessThan(result.bars[2].at);
  });
});
