import { expect, it, vi } from "vitest";
import { monitorStrategy, saveLabResult, sizePortfolio } from "./actions";

const mock = vi.hoisted(() => ({
  strategy: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  snapshot: vi.fn(), parse: vi.fn(), monitor: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ requireUserId: async () => "owner" }));
vi.mock("@/lib/db", () => ({ db: { strategy: mock.strategy, forwardSnapshot: { findFirst: mock.snapshot } } }));
vi.mock("@/lib/engine", () => ({ engine: { parseTrades: mock.parse, monitor: mock.monitor }, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, f: () => unknown) => f() }));
vi.mock("@/lib/storage", () => ({}));
vi.mock("@/lib/admin", () => ({}));
vi.mock("@/lib/apiKeys", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const strategyId = "cm01234567890123456789012";

it("does not read another user's evidence", async () => {
  mock.strategy.findFirst.mockResolvedValueOnce(null);
  expect((await monitorStrategy({ strategyId, cutoff: null })).ok).toBe(false);
  expect(mock.strategy.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: strategyId, userId: "owner" } }));
  expect(mock.snapshot).not.toHaveBeenCalled();
  expect(mock.monitor).not.toHaveBeenCalled();
});

it("checks currency on the server before retrieving trade lists", async () => {
  mock.strategy.findMany.mockResolvedValueOnce([{ market: "Indian options", daysPerYear: 252 }, { market: "US futures prop", daysPerYear: 252 }]);
  const r = await sizePortfolio({ cutoff: "2026-01-01", budget: 100, lists: [strategyId, strategyId + "a"].map(id => ({ strategyId: id, weight: 1 })) });
  expect(r).toEqual({ ok: false, error: "Use one currency and one trading calendar per portfolio." });
});

it("replaces normalized paper trades with the metrics atomically and rejects a partial import", async () => {
  mock.strategy.findFirst.mockResolvedValue({ id: strategyId, name: "Alpha" });
  mock.parse.mockResolvedValue({ trades: [{ day: "2026-01-02", pnl: -2 }], rejected_lines: 1 });
  const input = { strategyId, as: "forward", mode: "paper", source: "Groww", metrics: { trades: 1 } } as const;
  expect((await saveLabResult({ ...input, tradesCsv: "broken\n2026-01-02,-2" })).ok).toBe(false);
  expect(mock.strategy.update).not.toHaveBeenCalled();
  expect((await saveLabResult({ ...input, tradesCsv: "date,pnl\n2026-01-02,-2" })).ok).toBe(true);
  const snapshot = { mode: "paper", source: "Groww", tradesCsv: "2026-01-02,-2", count: 1 };
  expect(mock.strategy.update).toHaveBeenCalledWith({ where: { id: strategyId }, data: {
    forward: { trades: 1, since: "2026-01-02" }, validation: { from: { forward: "import" } }, forwardSnapshot: { upsert: { create: snapshot, update: snapshot } },
  } });
});
