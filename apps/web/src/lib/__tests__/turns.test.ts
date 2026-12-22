import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ held: new Map<string, string>(), slots: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/engine", () => ({ EngineError: class extends Error {} }));
vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: async (_sql: unknown, key: string, token: string) => (h.held.has(key) ? [] : (h.held.set(key, token), [{ key }])),
    testTurn: { deleteMany: async ({ where }: { where: { key: string; token: string } }) => { if (h.held.get(where.key) === where.token) h.held.delete(where.key); } },
    engineSlot: { deleteMany: async () => null, create: async () => ({ id: String(++h.slots) }), count: async () => h.slots, delete: async () => { h.slots--; } },
  },
}));
import { withEngineSlot } from "../slots";
import { inTurn } from "../turns";

beforeEach(() => { h.held.clear(); h.slots = 0; });
const busy = () => new Error("busy");
const test = (log: string[], id: string, ms = 20) => async () => { log.push(`${id} in`); await new Promise((r) => setTimeout(r, ms)); log.push(`${id} out`); };

it("runs two tests on one instrument one after the other, and other instruments at once", async () => {
  const log: string[] = [], until = Date.now() + 2000;
  await Promise.all([inTurn("u", "NSE/NIFTY", until, test(log, "a"), busy, 5), inTurn("u", "NSE/NIFTY", until, test(log, "b"), busy, 5), inTurn("u", "BINANCE/BTCUSDT", until, test(log, "c"), busy, 5)]);
  expect(log.indexOf("b in")).toBeGreaterThan(log.indexOf("a out"));
  expect(log.indexOf("c in")).toBeLessThan(log.indexOf("a out"));
});

it("says so when the wait is over, and frees the turn after a failure", async () => {
  await expect(inTurn("u", "X", 0, async () => { throw new Error("test failed"); }, busy)).rejects.toThrow("test failed");
  const first = inTurn("u", "X", 0, test([], "a", 30), busy);
  await expect(inTurn("u", "X", 0, test([], "b"), busy)).rejects.toThrow("busy");
  await first;
  await expect(inTurn("u", "X", 0, async () => 1, busy)).resolves.toBe(1);
});

it("waits for an engine slot only when it is told how long", async () => {
  const two = [withEngineSlot("u", test([], "a", 30)), withEngineSlot("u", test([], "b", 30))];
  await new Promise((r) => setTimeout(r, 5));
  await expect(withEngineSlot("u", async () => 1)).rejects.toThrow("already in progress");
  await expect(withEngineSlot("u", async () => 2, Date.now() + 5000)).resolves.toBe(2);
  await Promise.all(two);
}, 10_000);
