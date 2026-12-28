import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const recent = vi.fn();
vi.mock("@/lib/live/recent", () => ({ recentSessions: (...a: unknown[]) => recent(...a) }));

import { readTape } from "../live/tape";

const at = (iso: string) => Date.parse(iso);
const NOW = at("2026-12-28T04:41:00Z");   // Monday 10:11 IST: India open, US cash shut

/** ticker -> [price, previous close, time of the price] */
const QUOTES: Record<string, [number, number, string]> = {
  "^NSEI": [25178.9, 25280.4, "2026-12-28T04:40:30Z"],
  "^NSEBANK": [62641.95, 62977.1, "2026-12-28T04:40:30Z"],
  "^BSESN": [81900, 82000, "2026-12-28T04:26:00Z"],
  "^NDX": [27000, 27100, "2026-12-24T18:00:00Z"],
  "^GSPC": [7400, 7420, "2026-12-24T18:00:00Z"],
  "GC=F": [3600, 3640, "2026-12-28T04:11:00Z"],
};

let asked: string[] = [];
function answer(url: string): Response {
  if (url.includes("coinbase")) return Response.json({ price: "48000", price_percentage_change_24h: "-1.5" });
  const u = new URL(url), ticker = decodeURIComponent(u.pathname.split("/").pop()!);
  asked.push(`${ticker} ${u.searchParams.get("range")}`);
  const q = QUOTES[ticker];
  return q ? Response.json({ chart: { result: [{ meta: { regularMarketPrice: q[0], chartPreviousClose: q[1], regularMarketTime: at(q[2]) / 1000 } }] } })
    : new Response("", { status: 404 });
}

beforeEach(() => {
  asked = [];
  recent.mockReset();
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => answer(String(url))));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the desk tape", () => {
  it("reads index prices from Yahoo and never asks the broker", async () => {
    const items = await readTape("u1", true);
    expect(items.map((i) => i.name)).toEqual(["NIFTY", "BANKNIFTY", "SENSEX", "NDX", "SPX", "GOLD", "BTC"]);
    expect(recent).not.toHaveBeenCalled();
    expect(asked.sort()).toEqual(["GC=F 1d", "^BSESN 1d", "^GSPC 1d", "^NDX 1d", "^NSEBANK 1d", "^NSEI 1d"]);
    expect(items[0]).toMatchObject({ price: 25178.9, late: "live", href: "/app/markets?at=india%3ANIFTY" });
    expect(items[0].change).toBeCloseTo((25178.9 / 25280.4 - 1) * 100, 6);
    expect(items[3].href).toBe("/app/markets?at=us%3ANDX");
  });

  it("says how old each price is from its own time", async () => {
    const late = Object.fromEntries((await readTape("u1", true)).map((i) => [i.name, i.late]));
    expect(late).toEqual({
      NIFTY: "live", BANKNIFTY: "live", SENSEX: "15 min late", NDX: "as of 12-24 23:30 IST", SPX: "as of 12-24 23:30 IST",
      GOLD: "30 min late", BTC: "24 h change",
    });
  });

  it("shows a source that fails as no answer", async () => {
    delete QUOTES["^NSEI"];
    const [nifty, bank] = await readTape("u1", true);
    expect(nifty).toMatchObject({ price: null, change: null, late: "no answer" });
    expect(bank.price).toBe(62641.95);
    QUOTES["^NSEI"] = [25178.9, 25280.4, "2026-12-28T04:40:30Z"];
  });

  it("keeps Yahoo to admins: others get the broker's last close for India", async () => {
    recent.mockImplementation(async (_u, code) => code === "NIFTY"
      ? [{ at: at("2026-12-23T09:59:00Z"), close: 100 }, { at: at("2026-12-24T09:59:00Z"), close: 101 }] : undefined);
    const items = await readTape("u2", false);
    expect(asked).toEqual([]);
    expect(items[0]).toMatchObject({ price: 101, late: "close 12-24" });
    expect(items[1]).toMatchObject({ price: null, late: "log in to ICICI" });
    expect(items.slice(3, 6).map((i) => [i.price, i.late])).toEqual([[null, "admins only"], [null, "admins only"], [null, "admins only"]]);
    expect(items[6].price).toBe(48000);
  });
});
