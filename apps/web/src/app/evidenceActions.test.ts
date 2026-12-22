import { beforeEach, expect, it, vi } from "vitest";
import { attachRun, saveRobustness, saveStrategy } from "./actions";

const mock = vi.hoisted(() => ({
  strategy: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn(), count: vi.fn() },
  searchRun: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
  pbo: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ requireUserId: async () => "owner" }));
vi.mock("@/lib/db", () => ({ db: { strategy: mock.strategy, searchRun: mock.searchRun, $transaction: mock.transaction } }));
vi.mock("@/lib/engine", () => ({ engine: { pbo: mock.pbo }, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, f: () => unknown) => f() }));
vi.mock("@/lib/storage", () => ({}));
vi.mock("@/lib/admin", () => ({}));
vi.mock("@/lib/apiKeys", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const strategyId = "cm01234567890123456789012";
const typed = { name: "A", market: "Crypto", stage: "idea", backtest: { sharpe: 9 }, forward: { sharpe: 9 }, validation: { dsr: 0.99, pbo: 0, cost: "pass" } } as const;

beforeEach(() => vi.clearAllMocks());

it("drops typed metrics and checks when a strategy is created or saved", async () => {
  mock.strategy.count.mockResolvedValue(0);
  mock.strategy.create.mockResolvedValue({ id: "new" });
  expect((await saveStrategy(typed)).ok).toBe(true);
  expect(mock.strategy.create.mock.calls[0][0].data).toMatchObject({ backtest: {}, forward: {}, validation: { cost: "pass" } });
  expect(mock.strategy.create.mock.calls[0][0].data.validation).not.toHaveProperty("dsr");

  mock.strategy.findFirst.mockResolvedValue({ validation: { dsr: 0.1, from: { dsr: "run1" } } });
  mock.strategy.updateMany.mockResolvedValue({ count: 1 });
  expect((await saveStrategy({ ...typed, id: strategyId })).ok).toBe(true);
  const data = mock.strategy.updateMany.mock.calls[0][0].data;
  expect(data.validation).toEqual({ dsr: 0.1, from: { dsr: "run1" }, cost: "pass" });
  expect(data).not.toHaveProperty("backtest");
  expect(data).not.toHaveProperty("forward");
});

it("attaches only the signed in user's run and strategy, and not over an imported trade list", async () => {
  mock.searchRun.findFirst.mockResolvedValue(null);
  mock.strategy.findFirst.mockResolvedValue({ name: "A", validation: {}, tradesCsv: null, _count: { trades: 0 } });
  expect((await attachRun({ runId: "r", strategyId })).ok).toBe(false);
  expect(mock.searchRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "r", userId: "owner" } }));

  mock.searchRun.findFirst.mockResolvedValue({ id: "r", summary: { kind: "backtest", rows: [{ params: {}, metrics: { total_trades: 3, sharpe: 1 } }] } });
  mock.strategy.findFirst.mockResolvedValue({ name: "A", validation: {}, tradesCsv: null, _count: { trades: 4 } });
  expect((await attachRun({ runId: "r", strategyId })).ok).toBe(false);
  expect(mock.transaction).not.toHaveBeenCalled();

  mock.strategy.findFirst.mockResolvedValue({ name: "A", validation: {}, tradesCsv: null, _count: { trades: 0 } });
  expect(await attachRun({ runId: "r", strategyId })).toEqual({ ok: true, data: { name: "A" } });
  expect(mock.searchRun.update).toHaveBeenCalledWith({ where: { id: "r" }, data: { strategyId } });
  expect(mock.strategy.update.mock.calls[0][0].data).toMatchObject({ backtest: { trades: 3, sharpe: 1 }, validation: { from: { backtest: "r" } } });
});

it("saves the robustness number the server computed, with the run it came from", async () => {
  const csv = Array.from({ length: 12 }, (_, i) => `${i / 1000},${-i / 1000}`).join("\n");
  const stored = { name: "A", validation: { cost: "pass", from: { backtest: "bt1" } }, updatedAt: new Date(1) };
  // Something else was saved on the strategy while the engine was busy.
  mock.strategy.findFirst.mockResolvedValueOnce(stored).mockResolvedValue({ ...stored, validation: { cost: "fail", from: { backtest: "bt1" } }, updatedAt: new Date(2) });
  mock.strategy.updateMany.mockResolvedValue({ count: 1 });
  mock.pbo.mockResolvedValue({ pbo: 0.4, logits: [1, 2], n_splits: 2 });
  mock.searchRun.create.mockResolvedValue({ id: "run9" });
  expect(await saveRobustness({ strategyId, test: "pbo", csv })).toEqual({ ok: true, data: { name: "A", value: 0.4, runId: "run9" } });
  expect(mock.searchRun.create.mock.calls[0][0].data).toMatchObject({ userId: "owner", strategyId, combinations: 2 });
  expect(mock.searchRun.create.mock.calls[0][0].data.summary).not.toHaveProperty("logits");
  expect(mock.strategy.updateMany).toHaveBeenCalledWith({
    where: { id: strategyId, userId: "owner", updatedAt: new Date(2) },
    data: { validation: { cost: "fail", pbo: 0.4, from: { backtest: "bt1", pbo: "run9" } } },
  });
});

it("does not write a check onto a backtest that was replaced while the test ran", async () => {
  const csv = Array.from({ length: 12 }, (_, i) => `${i / 1000},${-i / 1000}`).join("\n");
  mock.strategy.findFirst
    .mockResolvedValueOnce({ name: "A", validation: { from: { backtest: "bt1" } }, updatedAt: new Date(1) })
    .mockResolvedValue({ name: "A", validation: { from: { backtest: "bt2" } }, updatedAt: new Date(2) });
  mock.pbo.mockResolvedValue({ pbo: 0.4, logits: [], n_splits: 2 });
  mock.searchRun.create.mockResolvedValue({ id: "run9" });
  const r = await saveRobustness({ strategyId, test: "pbo", csv });
  expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed while the test ran/) });
  expect(mock.strategy.updateMany).not.toHaveBeenCalled();
});
