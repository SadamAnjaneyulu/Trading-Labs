import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as unknown[], runTool: vi.fn(), where: undefined as unknown, chat: null as unknown, saved: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { chatMessage: { findMany: vi.fn(async (q: { where: unknown }) => { h.where = q.where; return h.rows.slice(0, (q as { take?: number }).take); }), update: vi.fn(async (q: unknown) => { h.saved = q; }) },
  chatSession: { findFirst: vi.fn(async () => h.chat) } } }));
vi.mock("@/lib/research/tools", () => ({ runTool: h.runTool }));

import { editCard, openCards, runCard, runOpenCards } from "../runCard";
import { saysRun } from "../research/setups";

const card = { kind: "card", id: "c1", tool: "test_idea", args: { symbol: "NIFTY" }, words: "my rule", rows: [], notTested: [] };

beforeEach(() => {
  h.rows = [{ steps: [{ tool: "test_idea", args: {}, ok: true, result: card }] }];
  h.runTool.mockReset();
  h.chat = { busyUntil: null };
  h.saved = undefined;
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
  it("says which setting to change when the test cannot read the card, not that a model was told to fix it", async () => {
    h.runTool.mockRejectedValue(Object.assign(new Error("Invalid test_option_idea request: target_r: expected number."), { say: "Not run yet: the agent filled a setting wrongly and was told to fix it." }));
    const r = await runCard("u", "chat", "c1");
    expect(r.ok && r.text).toMatch(/A setting on the card is not one the test can use/);
    expect(r.ok && r.text).not.toMatch(/agent filled/);
  });
  it("says why when the test is refused", async () => {
    h.runTool.mockRejectedValue(Object.assign(new Error("No bars."), { say: "Not run: no bars." }));
    const r = await runCard("u", "chat", "c1");
    expect(r.ok && r.text).toBe("**Did not run.** Not run: no bars.");
  });
});

const full = { ...card, args: { symbol: "NIFTY", params: { stop_value: 50 } }, problems: [], edited: [], pasted: "",
  fields: [{ key: "params.stop_value", label: "Stop size", value: "50", kind: "number" }] };
const row = (...cards: object[]) => ({ id: 9, steps: cards.map((c) => ({ tool: "test_idea", args: {}, ok: true, result: c })) });

describe("an incomplete card", () => {
  it("does not run, from the button or from words", async () => {
    h.rows = [row({ ...full, problems: [{ field: "params.stop_value", text: "The stop needs a size." }] })];
    for (const r of [await runCard("u", "chat", "c1"), await runOpenCards("u", "chat")]) expect(r).toMatchObject({ ok: true, text: expect.stringMatching(/Nothing ran.*The stop needs a size\./), steps: [] });
    expect(h.runTool).not.toHaveBeenCalled();
  });
});

describe("typing run it", () => {
  it("runs every card of the last answer, as confirmed", async () => {
    h.rows = [row(full, { ...full, id: "c2", args: { symbol: "SENSEX" } })];
    h.runTool.mockResolvedValue({ summary: "", data: { kind: "universe" }, runId: "r1" });
    expect((await runOpenCards("u", "chat"))?.steps).toHaveLength(2);
    expect(h.runTool.mock.calls.map((c) => [c[0].confirmed, c[2].symbol])).toEqual([[true, "NIFTY"], [true, "SENSEX"]]);
  });
  it("leaves an older card alone when the last answer had none, and one that was tested", async () => {
    h.rows = [{ id: 10, steps: [] }, row(full)];
    expect(await runOpenCards("u", "chat")).toBeNull();
    expect(await openCards("u", "chat")).toHaveLength(1);
    h.rows = [{ id: 11, steps: [], tested: true }, row(full)];
    expect(await openCards("u", "chat")).toEqual([]);
  });
  it.each([["yes", true], ["Run it", true], ["ok run the tests", true], ["Yes go ahead", true], ["A", false], ["ok", false], ["run it on sensex", false], ["yes but stop 40", false]])("%s: %s", (words, is) => {
    expect(saysRun(words, true)).toBe(is);
  });
});

describe("what the card review found", () => {
  const found = { ...full, notTested: ['Not on the card: "no entries during lunch"'] };
  it("is not dropped by typing run it", async () => {
    h.rows = [row(found)];
    const r = await runOpenCards("u", "chat");
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining('This test cannot hold part of your idea: "no entries during lunch"'), steps: [] });
    expect(h.runTool).not.toHaveBeenCalled();
  });
  it("stays on the card after a change by hand", async () => {
    h.rows = [row(found)];
    h.runTool.mockResolvedValue({ summary: "", data: { ...full, args: { symbol: "NIFTY", params: { stop_value: 60 } } } });
    const r = await editCard("u", "chat", "c1", { "params.stop_value": "60" });
    expect(r.ok && r.card.notTested).toEqual(['Not on the card: "no entries during lunch"']);
  });
  it("is checked again after a change by hand, and goes when the change closed it", async () => {
    h.rows = [row(found)];
    h.runTool.mockResolvedValue({ summary: "", data: { ...full, args: { symbol: "NIFTY", params: { stop_value: 60 } } } });
    const r = await editCard("u", "chat", "c1", { "params.stop_value": "60" }, async () => []);
    expect(r.ok && r.card.notTested).toEqual([]);
    h.rows = [row(found)];
    const kept = await editCard("u", "chat", "c1", { "params.stop_value": "60" }, async () => null);
    expect(kept.ok && kept.card.notTested).toEqual(['Not on the card: "no entries during lunch"']);
  });
});

describe("changing a card by hand", () => {
  it("drafts it again with the change, runs nothing, and saves it in place", async () => {
    h.rows = [row(full)];
    h.runTool.mockImplementation(async (_c: unknown, _t: string, args: unknown) => ({ data: { ...full, args } }));
    expect(await editCard("u", "chat", "c1", { "params.stop_value": "30" })).toMatchObject({ ok: true, card: { args: { params: { stop_value: 30 } } } });
    expect(h.runTool).toHaveBeenCalledOnce();
    expect(h.runTool.mock.calls[0][0]).toMatchObject({ draft: true, cardId: "c1", edited: ["params.stop_value"] });
    expect(h.saved).toMatchObject({ where: { id: 9 }, data: { steps: [{ args: { params: { stop_value: 30 } } }] } });
  });
  it("is refused for another person's chat, a busy chat, a missing card and a setting the card does not have", async () => {
    h.rows = [row(full)];
    expect(await editCard("u", "chat", "nope", { "params.stop_value": "30" })).toMatchObject({ ok: false, status: 404 });
    expect(await editCard("u", "chat", "c1", { code: "import os" })).toMatchObject({ ok: false, status: 400 });
    h.chat = { busyUntil: new Date(Date.now() + 60_000) };
    expect(await editCard("u", "chat", "c1", { "params.stop_value": "30" })).toMatchObject({ ok: false, status: 409 });
    h.chat = null;
    expect(await editCard("u", "chat", "c1", { "params.stop_value": "30" })).toMatchObject({ ok: false, status: 404 });
    expect(h.saved).toBeUndefined();
  });
});
