import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), lockStart: vi.fn(), lakeBars: vi.fn(), breezeLive: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/brokers/store", () => ({ breezeLive: mocks.breezeLive }));
vi.mock("@/lib/engine", () => ({ engine: { lakeBars: mocks.lakeBars }, EngineError: Error }));
vi.mock("@/lib/research/tools", () => ({ lockStart: mocks.lockStart }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_userId: string, read: () => Promise<unknown>) => read() }));

import { GET } from "@/app/api/live/history/route";

const get = (query: string) => GET(new Request(`http://localhost/api/live/history?${query}`));
const stored = "venue=us&product=future&symbol=ES&date=2026-01-05&tf=60";

beforeEach(() => {
  vi.resetAllMocks();
  process.env.ADMIN_EMAILS = "desk@example.com";
  mocks.auth.mockResolvedValue({ user: { id: "viewer", email: "desk@example.com" } });
  mocks.lockStart.mockResolvedValue(null);
  mocks.lakeBars.mockResolvedValue({ columns: { ts: ["2026-01-05T14:30:00Z", "2026-01-06T14:30:00Z"],
    session_date: ["2026-01-05", "2026-01-06"], open: [1, 1], high: [2, 2], low: [1, 1], close: [2, 2] } });
});

describe("chart history route", () => {
  it("needs a signed-in viewer and a listed timeframe", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await get(stored)).status).toBe(401);
    mocks.auth.mockResolvedValue({ user: { id: "viewer", email: "desk@example.com" } });
    expect((await get(stored.replace("tf=60", "tf=7"))).status).toBe(400);
    expect(mocks.lakeBars).not.toHaveBeenCalled();
  });

  it("returns stored bars up to the chosen session only, and keeps the lock", async () => {
    const response = await get(stored);
    expect((await response.json()).bars).toHaveLength(1);
    expect(mocks.lakeBars).toHaveBeenCalledWith(expect.objectContaining({ resample_minutes: 60, market: "cme" }));
    mocks.lockStart.mockResolvedValue("2026-01-05");
    mocks.lakeBars.mockClear();
    expect((await get(stored)).status).toBe(403);
    expect(mocks.lakeBars).not.toHaveBeenCalled();
  });

  it("asks for an ICICI login before reading Indian bars", async () => {
    mocks.breezeLive.mockResolvedValue(null);
    const response = await get("venue=india&product=cash&symbol=TATSTE&tf=1440");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ login: true });
  });
});
