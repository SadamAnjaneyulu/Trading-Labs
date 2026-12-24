import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as unknown[], runTool: vi.fn(), where: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { chatMessage: { findMany: vi.fn(async (q: { where: unknown }) => { h.where = q.where; return h.rows; }) } } }));
vi.mock("@/lib/research/tools", () => ({ runTool: h.runTool }));

import { runCard } from "../runCard";

const card = { kind: "card", id: "c1", tool: "test_idea", args: { symbol: "NIFTY" }, words: "my rule", rows: [], notTested: [] };

beforeEach(() => {
  h.rows = [{ steps: [{ tool: "test_idea", args: {}, ok: true, result: card }] }];
  h.runTool.mockReset();
});

describe("running a card", () => {
  it("runs what was saved, for that user's chat only", async () => {
    h.runTool.mockResolvedValue({ summary: "", data: { kind: "universe" }, runId: "r1" });
    const r = await runCard("u", "chat", "c1");
    expect(h.where).toMatchObject({ chatId: "chat", chat: { userId: "u" } });
    expect(h.runTool).toHaveBeenCalledWith({ userId: "u", via: "agent", words: "my rule" }, "test_idea", { symbol: "NIFTY" });
    expect(r.ok && r.steps[0].runId).toBe("r1");
  });
  it("does nothing for a card that is not in the chat", async () => {
    expect((await runCard("u", "chat", "other")).ok).toBe(false);
    expect(h.runTool).not.toHaveBeenCalled();
  });
  it("says why when the test is refused", async () => {
    h.runTool.mockRejectedValue(Object.assign(new Error("No bars."), { say: "Not run: no bars." }));
    const r = await runCard("u", "chat", "c1");
    expect(r.ok && r.text).toBe("**Did not run.** Not run: no bars.");
  });
});
