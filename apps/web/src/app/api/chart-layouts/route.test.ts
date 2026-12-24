import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ db: { chartLayout: {
  findMany: mocks.findMany, findUnique: mocks.findUnique, count: mocks.count, upsert: mocks.upsert, deleteMany: mocks.deleteMany,
} } }));
import { DELETE, GET, PUT } from "./route";

const data = { tf: 5, style: "candles", indicators: { vwap: true }, overlays: {}, instrument: "india:cash:NIFTY",
  drawings: [{ id: "a", tool: "level", points: [{ at: 1, price: 100 }] }] };
const put = (body: unknown) => PUT(new Request("http://x/api/chart-layouts", { method: "PUT", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: "u1" } });
  mocks.findUnique.mockResolvedValue(null);
  mocks.count.mockResolvedValue(0);
});

describe("saved chart layouts", () => {
  it("asks for a sign in and writes nothing without one", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await put({ name: "A", data })).status).toBe(401);
    expect((await DELETE(new Request("http://x/api/chart-layouts?name=A", { method: "DELETE" }))).status).toBe(401);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
  });
  it("saves and deletes only the signed in person's layouts", async () => {
    expect((await put({ name: " Morning ", data })).status).toBe(200);
    expect(mocks.upsert.mock.calls[0][0]).toMatchObject({ where: { userId_name: { userId: "u1", name: "Morning" } }, create: { userId: "u1" } });
    await DELETE(new Request("http://x/api/chart-layouts?name=Morning", { method: "DELETE" }));
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1", name: "Morning" } });
  });
  it("refuses a drawing it cannot draw and a 31st layout", async () => {
    expect((await put({ name: "A", data: { ...data, drawings: [{ id: "a", tool: "level", points: [] }] } })).status).toBe(400);
    mocks.count.mockResolvedValue(30);
    expect((await put({ name: "A", data })).status).toBe(409);
    mocks.findUnique.mockResolvedValue({ id: "l" });                        // saving over one of the 30 still works
    expect((await put({ name: "A", data })).status).toBe(200);
  });
});
