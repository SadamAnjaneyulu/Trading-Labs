import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), lockStart: vi.fn(), lakeBars: vi.fn(), breezeLive: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/brokers/store", () => ({ breezeLive: mocks.breezeLive }));
vi.mock("@/lib/engine", () => ({ engine: { lakeBars: mocks.lakeBars }, EngineError: Error }));
vi.mock("@/lib/research/tools", () => ({ lockStart: mocks.lockStart }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_userId: string, read: () => Promise<unknown>) => read() }));

import { GET } from "@/app/api/live/bars/route";

const request = (query: string) => new Request(`http://localhost/api/live/bars?${query}`);
const stored = "venue=us&product=future&symbol=ES&date=2026-01-05";

beforeEach(() => {
  vi.resetAllMocks();
  process.env.ADMIN_EMAILS = "desk@example.com";
  mocks.auth.mockResolvedValue({ user: { id: "viewer", email: "desk@example.com" } });
  mocks.lockStart.mockResolvedValue(null);
  mocks.lakeBars.mockResolvedValue({ columns: {} });
});

describe("live bars route", () => {
  it("requires a signed-in viewer before checking the lock or reading stored data", async () => {
    mocks.auth.mockResolvedValue(null);
    const response = await GET(request(stored));
    expect(response.status).toBe(401);
    expect(mocks.lockStart).not.toHaveBeenCalled();
    expect(mocks.lakeBars).not.toHaveBeenCalled();
  });

  it("shows licensed US futures bars to admins only", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "guest", email: "guest@example.com" } });
    expect((await GET(request(stored))).status).toBe(403);
    expect(mocks.lakeBars).not.toHaveBeenCalled();
  });

  it("refuses the selected day when that viewer's lock starts", async () => {
    mocks.lockStart.mockResolvedValue("2026-01-05");
    const response = await GET(request(stored));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("locked from 2026-01-05") });
    expect(mocks.lockStart).toHaveBeenCalledWith("viewer", expect.objectContaining({ market: "cme", symbol: "ES" }));
    expect(mocks.lakeBars).not.toHaveBeenCalled();
  });

  it("allows the regular session immediately before the locked day", async () => {
    mocks.lockStart.mockResolvedValue("2026-01-06");
    const response = await GET(request(stored));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.lakeBars).toHaveBeenCalledWith(expect.objectContaining({
      market: "cme", symbol: "ES", start: "2026-01-05T14:30:00.000Z", end: "2026-01-05T21:00:00.000Z",
    }));
    expect(mocks.breezeLive).not.toHaveBeenCalled();
  });
});
