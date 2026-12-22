import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { auth } = vi.hoisted(() => ({ auth: vi.fn<() => Promise<{ user: { id: string } } | null>>() }));
vi.mock("@/auth", () => ({ auth }));

const now = Date.parse("2026-12-22T12:00:00Z");
const expiry = "2026-12-25T08:00:00Z";
const ticker = [
  ...[96, 97, 98, 99, 100, 101, 102, 103, 104].flatMap((strike) =>
    ["C", "P"].map((right) => ({ symbol: `BTC-261225-${strike}-${right}`, bidPrice: "5", askPrice: "7" }))),
  { symbol: "BTC-261231-100-C", bidPrice: "6", askPrice: "8" },
  { symbol: "ETH-261225-100-C", bidPrice: "3", askPrice: "4" },
  { symbol: "BTC-261221-100-C", bidPrice: "1", askPrice: "2" },
];

const request = (query = "base=BTC") => new Request(`https://desk.test/api/live/binance?${query}`);

function upstream(overrides: Record<string, Response> = {}) {
  const start = Date.parse("2026-12-21T00:00:00Z");
  const fetch = vi.fn(async (input: URL) => {
    const path = input.pathname.split("/").at(-1)!;
    const bodies: Record<string, unknown> = {
      ticker,
      index: { indexPrice: "100", time: now - 2000 },
      depth: { bids: [["5.5", "11"]], asks: [["6.5", "12"]] },
      openInterest: [{ symbol: "BTC-261225-100-C", sumOpenInterest: "9" }],
      klines: [[start, 0, 0, 0, "98", 0, start + 86_399_999]],
    };
    return overrides[path]?.clone() ?? Response.json(bodies[path]);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  auth.mockReset().mockResolvedValue({ user: { id: "desk-user" } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("desk Binance options route", () => {
  it("requires a desk session and rejects arbitrary upstream requests", async () => {
    const fetch = upstream();
    const { GET } = await import("./route");
    auth.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(401);
    for (const query of [
      "base=LINK", "base=BTC&url=https://example.com", "base=BTC&base=ETH",
      "base=BTC&expiry=2026-02-31T08%3A00%3A00Z",
    ]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shares upstream work and preserves the actual snapshot age", async () => {
    const fetch = upstream();
    const { GET } = await import("./route");
    const responses = await Promise.all([GET(request()), GET(request(`base=BTC&expiry=${expiry}`))]);
    const first = responses[0];
    expect(first.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await first.json();
    expect(data).toMatchObject({
      expiry, expiries: [expiry, "2026-12-31T08:00:00Z"], price: 100, books: 10,
      closes: { closes: [98], first: "2026-12-21", last: "2026-12-21" },
      chain: { at: "2026-12-22T11:59:58.000Z" },
    });
    expect(data.chain.slices[0].quotes.find((q: { right: string; strike: number }) => q.right === "C" && q.strike === 100))
      .toMatchObject({ oi: 9, depth: [[5.5, 11, 6.5, 12]] });
    const urls = fetch.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url.pathname.endsWith("/ticker"))).toHaveLength(1);
    expect(urls.filter((url) => url.pathname.endsWith("/depth"))).toHaveLength(10);
    expect(urls.filter((url) => url.pathname.endsWith("/klines"))).toHaveLength(1);
    expect(urls.find((url) => url.pathname.endsWith("/openInterest"))?.searchParams.get("expiration")).toBe("261225");

    vi.setSystemTime(now + 10_000);
    const cached = await (await GET(request())).json();
    expect(cached.chain.at).toBe(data.chain.at);
    expect(fetch).toHaveBeenCalledTimes(urls.length);
  });

  it("reports stale index data instead of leaving the analysis waiting for quotes", async () => {
    upstream({ index: Response.json({ indexPrice: "100", time: now - 35_000 }) });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("stale");
  });

  it("keeps ticker quotes available when optional endpoints fail", async () => {
    upstream({
      depth: Response.json({ msg: "internal details" }, { status: 500 }),
      openInterest: Response.json(null, { status: 500 }),
      klines: Response.json(null, { status: 500 }),
    });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      books: 0, closes: null,
      chain: { slices: [{ quotes: expect.arrayContaining([expect.objectContaining({ bid: 5, ask: 7 })]) }, expect.anything()] },
    });
  });

  it("reports regional unavailability without sending upstream response details", async () => {
    upstream({ ticker: Response.json({ msg: "upstream detail" }, { status: 451 }) });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Binance restricts access from the desk server's region." });
  });

  it("honors Binance's rate limit cooldown before making more options calls", async () => {
    const fetch = upstream({ ticker: Response.json(null, { status: 429, headers: { "Retry-After": "90" } }) });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("90");
    const calls = fetch.mock.calls.length;
    vi.setSystemTime(now + 10_000);
    const paused = await GET(request());
    expect(paused.status).toBe(503);
    expect(paused.headers.get("Retry-After")).toBe("80");
    expect(fetch).toHaveBeenCalledTimes(calls);
  });
});
