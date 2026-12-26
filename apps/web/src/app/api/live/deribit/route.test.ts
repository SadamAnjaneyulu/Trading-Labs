import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { auth } = vi.hoisted(() => ({ auth: vi.fn<() => Promise<{ user: { id: string } } | null>>() }));
vi.mock("@/auth", () => ({ auth }));

const now = Date.parse("2026-12-22T12:00:00Z");
const expiry = "2026-12-25T08:00:00Z";
// BTC options are quoted in BTC: 0.05 BTC at an index of 100 is 5 dollars.
const summary = [
  ...[96, 97, 98, 99, 100, 101, 102, 103, 104].flatMap((strike) =>
    ["C", "P"].map((right) => ({ instrument_name: `BTC-25DEC26-${strike}-${right}`, bid_price: 0.05, ask_price: 0.07, open_interest: strike === 100 && right === "C" ? 9 : 1 }))),
  { instrument_name: "BTC-31DEC26-100-C", bid_price: 0.06, ask_price: 0.08 },
  { instrument_name: "BTC-21DEC26-100-C", bid_price: 0.01, ask_price: 0.02 },
];

const request = (query = "base=BTC") => new Request(`https://desk.test/api/live/deribit?${query}`);

/** Order books are paced under Deribit's own get_order_book limit, so let the fake clock run. */
async function settle<T>(pending: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(10_000);
  return pending;
}

function upstream(overrides: Record<string, Response> = {}) {
  const start = Date.parse("2026-12-21T00:00:00Z") / 1000;
  const fetch = vi.fn(async (input: URL) => {
    const path = input.pathname.split("/").at(-1)!;
    const bodies: Record<string, unknown> = {
      get_book_summary_by_currency: { result: summary },
      get_index_price: { result: { index_price: 100 } },
      get_order_book: { result: { bids: [[0.055, 11]], asks: [[0.065, 12]] } },
      candles: [[start, 0, 0, 0, 98, 0]],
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

describe("desk crypto options route", () => {
  it("requires a desk session and rejects arbitrary upstream requests", async () => {
    const fetch = upstream();
    const { GET } = await import("./route");
    auth.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(401);
    for (const query of [
      "base=DOGE", "base=BTC&url=https://example.com", "base=BTC&base=ETH",
      "base=BTC&expiry=2026-02-31T08%3A00%3A00Z",
    ]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shares upstream work and preserves the actual snapshot age", async () => {
    const fetch = upstream();
    const { GET } = await import("./route");
    const responses = await settle(Promise.all([GET(request()), GET(request(`base=BTC&expiry=${expiry}`))]));
    const first = responses[0];
    expect(first.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await first.json();
    expect(data).toMatchObject({
      expiry, expiries: [expiry, "2026-12-31T08:00:00Z"], price: 100, books: 10,
      closes: { closes: [98], first: "2026-12-21", last: "2026-12-21" },
      chain: { at: "2026-12-22T12:00:00.000Z" },
    });
    expect(data.chain.slices[0].quotes.find((q: { right: string; strike: number }) => q.right === "C" && q.strike === 100))
      .toMatchObject({ oi: 9, bid: expect.closeTo(5.5), ask: expect.closeTo(6.5), depth: [[expect.closeTo(5.5), 11, expect.closeTo(6.5), 12]] });
    const urls = fetch.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url.pathname.endsWith("/get_book_summary_by_currency"))).toHaveLength(1);
    expect(urls.find((url) => url.pathname.endsWith("/get_book_summary_by_currency"))?.searchParams.get("currency")).toBe("BTC");
    expect(urls.filter((url) => url.pathname.endsWith("/get_order_book"))).toHaveLength(10);
    expect(urls.filter((url) => url.pathname.endsWith("/candles"))).toHaveLength(3);

    vi.setSystemTime(now + 10_000);
    const cached = await (await GET(request())).json();
    expect(cached.chain.at).toBe(data.chain.at);
    expect(fetch).toHaveBeenCalledTimes(urls.length);
  });

  it("keeps ticker quotes available when optional endpoints fail", async () => {
    upstream({
      get_order_book: Response.json({ msg: "internal details" }, { status: 500 }),
      candles: Response.json(null, { status: 500 }),
    });
    const { GET } = await import("./route");
    const res = await settle(GET(request()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      books: 0, closes: null,
      chain: { slices: [{ quotes: expect.arrayContaining([expect.objectContaining({ bid: expect.closeTo(5), ask: expect.closeTo(7) })]) }, expect.anything()] },
    });
  });

  it("reports regional unavailability without sending upstream response details", async () => {
    upstream({ get_index_price: Response.json({ msg: "upstream detail" }, { status: 451 }) });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Deribit denied access from the desk server (HTTP 451)." });
  });

  it("honors Deribit's rate limit cooldown before making more options calls", async () => {
    const fetch = upstream({ get_book_summary_by_currency: Response.json(null, { status: 429 }) });
    const { GET } = await import("./route");
    const res = await GET(request());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    const calls = fetch.mock.calls.length;
    vi.setSystemTime(now + 10_000);
    const paused = await GET(request());
    expect(paused.status).toBe(503);
    expect(paused.headers.get("Retry-After")).toBe("20");
    expect(fetch).toHaveBeenCalledTimes(calls);
  });

  it("keeps order book calls under Deribit's limit of 1 a second with a burst of 5", async () => {
    const times: number[] = [];
    const fetch = upstream();
    const inner = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (input: URL) => {
      if (input.pathname.endsWith("/get_order_book")) times.push(Date.now());
      return inner(input);
    });
    const { GET } = await import("./route");
    const res = await settle(GET(request()));
    expect(res.status).toBe(200);
    expect((await res.json()).books).toBe(10);
    expect(times).toHaveLength(10);
    // Never more than 5 in any one second window.
    for (const t of times) expect(times.filter((u) => u >= t && u < t + 1_000).length).toBeLessThanOrEqual(5);
  });

  it("pauses only the order books when Deribit refuses them, and the chain keeps updating", async () => {
    const fetch = upstream({ get_order_book: Response.json(null, { status: 429 }) });
    const { GET } = await import("./route");
    const res = await settle(GET(request()));
    expect(res.status).toBe(200);
    expect((await res.json()).books).toBe(0);
    const books = () => fetch.mock.calls.filter(([url]) => url.pathname.endsWith("/get_order_book")).length;
    const before = books();
    expect(before).toBeLessThanOrEqual(4);
    vi.setSystemTime(now + 16_000);
    const next = await GET(request());
    expect(next.status).toBe(200);
    expect(books()).toBe(before);
  });
});
