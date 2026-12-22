import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ lock: vi.fn(), create: vi.fn(), study: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { oosLock: { findFirst: mock.lock }, searchRun: { create: mock.create } } }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: async (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/engine", () => ({ engine: { orderBook: mock.study }, EngineError: class extends Error {} }));
vi.mock("@/lib/codeRunner", () => ({ runPythonStrategy: async () => ({}) }));

import { runTool } from "../research/tools";

const row = { band_pct: 1, horizon_minutes: 5, n: 900, independent: 900, corr: -0.12, t: -3.6, first_half: -0.13, second_half: -0.11, fifths_bps: [2, 1, 0, -1, -2], passes: true };
const result = { market: "binance-perp", symbol: "BTCUSDT", start: "2026-01-01", end: "2026-01-31", days: 31, missing_days: ["2026-01-09"], samples: 900, tests: 1, strict_t: 1.96, rows: [row] };
const ask = (end = "2026-01-31") => runTool({ userId: "u", via: "app" }, "order_book_study", { symbol: "BTCUSDT", start: "2026-01-01", end });

describe("order_book_study", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.lock.mockResolvedValue(null);
    mock.create.mockResolvedValue({ id: "run1" });
    mock.study.mockResolvedValue(result);
  });

  it("runs, records every test and says what it is not", async () => {
    const r = await ask();
    expect(mock.create).toHaveBeenCalledOnce();
    expect(JSON.stringify(mock.create.mock.calls[0])).toContain('"combinations":1');
    expect(r.summary).toContain("2026-01-09");
    expect(r.summary).toContain("not a tested strategy");
    expect(r.summary).toContain("within 1%*");
  });

  it("refuses to read locked out of sample days, and allows the day before the lock", async () => {
    mock.lock.mockResolvedValue({ oosStart: new Date("2026-01-31T00:00:00Z") });
    await expect(ask()).rejects.toThrow("locked from 2026-01-31");
    expect(mock.study).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled();
    await ask("2026-01-30");
    expect(mock.study).toHaveBeenCalledOnce();
  });

  it("refuses a bad symbol or date before any download", async () => {
    await expect(runTool({ userId: "u", via: "app" }, "order_book_study", { symbol: "btc/usdt", start: "2026-01-01", end: "x" })).rejects.toThrow();
    expect(mock.study).not.toHaveBeenCalled();
  });
});
