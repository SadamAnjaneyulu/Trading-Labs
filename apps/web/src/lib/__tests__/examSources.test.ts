import { beforeEach, describe, expect, it, vi } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any */
const h = vi.hoisted(() => ({ db: {} as Record<string, any> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: {}, EngineError: class extends Error {} }));

import { examLists, listExamSources } from "../examSources";
import { loadLists } from "../fundedRun";

const trade = (session: string, hour = "18", pnl = 100) => ({ session, entry: `${session}T15:00:00+00:00`, exit: `${session}T${hour}:00:00+00:00`, pnl, mae: -50, mfe: 150 });
const exam = (id: string, over: Record<string, unknown> = {}) => ({
  id, userId: "u", idea: `idea-${id}`, label: `gap on ${id}`, series: "cme/NQ/1m", source: "unseen", status: "pass", days: 120,
  firstDay: new Date("2025-01-06T00:00:00Z"), lastDay: new Date("2025-06-30T00:00:00Z"),
  trades: { bar: 5, rows: [trade("2025-01-07"), trade("2025-04-01"), trade("2025-06-27", "22")] }, ...over,
});
let exams: any[];
beforeEach(() => {
  exams = [exam("a"), exam("b", { series: "cme/MES/1m", firstDay: new Date("2025-03-03T00:00:00Z") })];
  h.db.finalExam = { findMany: vi.fn(async ({ where }) => exams.filter((e) => e.userId === where.userId)) };
});

describe("passed exams as trade lists", () => {
  it("are listed with how many trades each firm would not have allowed", async () => {
    const [a] = await listExamSources("u");
    expect(a).toMatchObject({ id: "a", market: "cme", symbol: "NQ", first: "2025-01-06", last: "2025-06-30", trades: 3 });
    // The 22:00 UTC exit is 17:00 in Chicago, after every firm's close. 18:00 UTC is 13:00, inside all of them.
    expect(a!.late.topstep).toBe(1);
    expect(a!.late.apex).toBe(1);
  });

  it("leave out failed, frozen, stock and non dollar exams, ones with no stored trades, and rules that failed any exam", async () => {
    exams = [
      exam("fail", { status: "fail" }), exam("waiting", { status: "waiting" }), exam("stocks", { source: "stocks" }), exam("nse", { series: "nse/NIFTY/1m" }),
      exam("old", { trades: null }), exam("twice", { idea: "x" }), exam("twice-failed", { idea: "x", status: "fail", source: "new_days" }), exam("ok", { source: "new_days" }),
    ];
    expect((await listExamSources("u")).map((e) => e.id)).toEqual(["ok"]);
  });

  it("are cut to the days every chosen exam covers", async () => {
    const r = await examLists("u", [{ examId: "a", name: "A", contracts: 2 }, { examId: "b", name: "B", contracts: 1, minis: 0.1 }]);
    expect(r.lists[0]).toEqual({ name: "A", contracts: 2, trades_csv: "2025-04-01,100,-50,150\n2025-06-27,100,-50,150" });
    expect(r.lists[1]).toMatchObject({ name: "B", minis: 0.1 });
    expect(r.days).toEqual({ first: "2025-03-03", last: "2025-06-30" });
  });

  it("are refused when the chosen exams hardly share any days, or the exam is not the user's", async () => {
    exams[1] = exam("b", { firstDay: new Date("2025-06-23T00:00:00Z") });
    await expect(examLists("u", [{ examId: "a", name: "A", contracts: 1 }, { examId: "b", name: "B", contracts: 1 }])).rejects.toThrow(/share only 6 trading days/);
    await expect(examLists("someone", [{ examId: "a", name: "A", contracts: 1 }])).rejects.toThrow(/passed exam/);
  });
});

describe("the simulator's loader", () => {
  it("takes passed exams on their own, and never mixed with saved or pasted lists", async () => {
    const r = await loadLists("u", [{ examId: "a", name: "A", contracts: 1 }]);
    expect(r).toMatchObject({ currency: "USD", lists: [{ name: "A" }] });
    await expect(loadLists("u", [{ examId: "a", name: "A", contracts: 1 }, { name: "B", contracts: 1, trades_csv: "2025-04-01,5" }])).rejects.toThrow(/cannot be mixed/);
  });
});
