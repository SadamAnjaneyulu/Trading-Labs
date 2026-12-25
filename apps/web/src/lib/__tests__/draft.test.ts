import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ engine: {} as Record<string, unknown>, db: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));

import type { Card } from "../card";
import { applyEdits } from "../draft";
import { chatAccess } from "../runAccess";
import { runTool, type ToolContext } from "../research/tools";

/**
 * The failures of 24 December, with the settings the free models really sent. The user's words are reworded, since
 * this repository is public.
 */
const OLD_REPLY = `Understood: **2\u2011SD band reversal** on NIFTY, BANKNIFTY and SENSEX (5 min bars).

**Assumed parameters**
- **Band calculation:** 20\u2011period simple moving average \u00b1 2 \u00d7 standard deviation of the close.
- **Entry:** Long when the price touches the lower band. Short when it touches the upper band.
- **Stop\u2011loss:** 50 points from the band that was touched.
- **Take\u2011profit:** Mid\u2011point of the two bands.
- **Costs:** fee 0.1%, slippage 0.5 points.
- **Data period:** 2025-01-01 to 2025-12-31.

\`\`\`python
def strategy(bars, ex):
    volume = bars['volume']
    sl = entry_price + 50
\`\`\``;
const INVENTED = { capital: 100000, contracts: 1, cost_per_contract: 0, days_per_year: 252, fee_pct: 0, intrabar: "stop_first", point_value: 1, slippage_points: 0 };
const CODE = "PARAMS = {}\ndef strategy(bars, ex):\n    sl = entry_price + 50\n    return []\n";
const BAND = { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "band_fade", hours: "09:15-15:30 Asia/Kolkata", start: "2025-01-01", end: "2025-12-31", execution: INVENTED };
const bandParams = (target_type: string, target_value: number) => ({ length: 20, mult: 2, stop_type: "points", stop_value: 50, target_type, target_value });
const TYPED = "Entry: when price touches the lower band and then moves back above it.\nExit: fixed 10\u2011point target, 50\u2011point stop.\nIntraday: closed at session end.\nSettings: point value 65, cost \u20b9990 per contract, slippage 0.1 pts.\nHours: 09:15\u201115:30 Asia/Kolkata.\nTimeframe: 5\u2011minute bars.";

const chat = (...texts: string[]) => {
  const a = chatAccess(texts.map((content) => ({ role: "user", content, note: "" })));
  return { userId: "u", via: "agent", draft: true, words: a.asked, pasted: a.pasted, latest: a.latest } satisfies ToolContext;
};
const draft = async (ctx: ToolContext, args: unknown) => (await runTool(ctx, "test_idea", args)).data as Card;
const params = (c: Card) => c.args.params as Record<string, unknown>;
const from = (c: Card, label: string) => c.rows.find((r) => r.label === label)?.from;

beforeEach(() => {
  h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [["nse", "NIFTY"], ["nse", "BANKNIFTY"], ["bse", "SENSEX"], ["nse", "RELIANCE"]].map(([market, symbol]) => ({ market, symbol, timeframe: "1m" })), options: [] }));
  h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: {}, code_sha256: "" }));
});

describe("what really failed", () => {
  it("turns a pasted old reply into its rule, without the reply's costs, dates or wrong code", async () => {
    const c = await draft(chat(OLD_REPLY), { ...BAND, template: undefined, code: CODE });
    expect(c.args).toMatchObject({ template: "band_fade", symbol: "NIFTY", timeframe: "5m" });
    expect(params(c)).toMatchObject({ length: 20, mult: 2, stop_type: "points", stop_value: 50, target_type: "mid", intraday: true });
    expect(c.args.code).toBeUndefined();
    expect(c.args.execution).toBeUndefined();
    expect(c.args.start).toBeUndefined();
    expect(c.problems).toEqual([]);
    expect(from(c, "Exit")).toBe("from your paste, check it");
  });
  it("puts the target the paste gave in place of the model's 0 points", async () => {
    const c = await draft(chat(OLD_REPLY, "test the idea on nifty 50", "A"), { ...BAND, params: bandParams("points", 0) });
    expect(params(c)).toMatchObject({ target_type: "mid", target_value: 0 });
    expect(c.problems).toEqual([]);
  });
  it("names a 0 target when nobody said what it should be, and offers the middle", async () => {
    const c = await draft(chat("test the 2SD band reversal on nifty 5 min bars, stop 50 points"), { ...BAND, params: bandParams("points", 0) });
    expect(c.problems).toEqual([expect.objectContaining({ field: "params.target_value", fix: expect.objectContaining({ edits: { "params.target_type": "mid" } }) })]);
  });
  it("drafts a rule typed out in full, and warns about what it cannot do", async () => {
    const c = await draft(chat(TYPED), { ...BAND, execution: { ...INVENTED, cost_per_contract: 990, point_value: 65, slippage_points: 0.1 }, params: bandParams("points", 10) });
    expect(params(c)).toMatchObject({ stop_value: 50, target_type: "points", target_value: 10 });
    expect(c.problems).toEqual([]);
    expect(c.args.start).toBeUndefined();
    expect(c.args.execution).toMatchObject({ cost_per_contract: 990, point_value: 65, slippage_points: 0.1 });
    expect(c.args.execution).not.toHaveProperty("capital");
    expect(c.notTested.join(" ")).toMatch(/then moves back above/);
    expect(c.notTested.join(" ")).toMatch(/10 point target is smaller/);
    expect(from(c, "Instrument")).toBe("chosen by the AI");
  });
});

describe("whatever a model sends becomes a card", () => {
  const words = "2SD band reversal on nifty 5 min bars, stop 50 points, target mid";
  const junk: [string, unknown][] = [
    ["nothing", {}], ["null", null], ["text for numbers", { ...BAND, params: { length: "x", mult: {}, stop_value: "abc", stop_type: "points" } }],
    ["a list", []], ["no instrument", { template: "band_fade" }], ["an unknown rule", { ...BAND, template: "magic" }], ["a wrong side", { ...BAND, params: { direction: "up" } }],
    ["another market", { ...BAND, market: "nse", symbol: "NIFTY 50" }], ["a grid", { ...BAND, params: { ...bandParams("mid", 0), length: [10, 20] } }],
  ];
  it.each(junk)("%s", async (_name, args) => {
    const c = await draft(chat(words), args);
    expect(c.kind).toBe("card");
    expect(c.args).toMatchObject({ market: "nse", symbol: "NIFTY", template: "band_fade" });
    expect(params(c)).toMatchObject({ length: 20, mult: 2, stop_value: 50, target_type: "mid", direction: "both" });
    expect(c.problems).toEqual([]);
  });
  it("gives a blank card, which cannot run, when nothing is known", async () => {
    const c = await draft(chat("test my strategy"), {});
    expect(c.problems!.map((p) => p.field)).toEqual(expect.arrayContaining(["instrument", "timeframe", "template"]));
  });
  it("asks for the exit nobody gave, on the card", async () => {
    const c = await draft(chat("Test a 15 minute opening range breakout on NIFTY 5 minute bars"), { ...BAND, template: "opening_range_breakout", params: { range_bars: 3 } });
    expect(c.problems).toEqual([expect.objectContaining({ field: "params.stop_type" })]);
  });
  it("blocks an instrument with no data and one with no point value", async () => {
    const c = await draft(chat("2SD band reversal on ES 5 min bars, stop 5 points, target mid"), { ...BAND, market: "cme", symbol: "ES" });
    expect(c.problems!.map((p) => p.field)).toContain("instrument");
  });
  it("marks a size the model made up", async () => {
    const c = await draft(chat("15 minute opening range breakout on nifty 5 min bars, stop at the other side of the range"), { ...BAND, template: "opening_range_breakout", params: { range_bars: 3, stop_type: "range", target_type: "r", target_value: 3 } });
    expect(from(c, "Exit")).toBe("chosen by the AI: 3");
    expect(c.problems).toMatchObject([{ field: "params.target_value", confirm: true, fix: { label: "Use 3" } }]);
  });
});

describe("changing a card", () => {
  const words = "2SD band reversal on nifty 5 min bars, stop 50 points, target mid";
  const first = () => draft(chat(words), { ...BAND, params: bandParams("mid", 0) });
  it("keeps every other setting when the user changes one in words, whatever the model sends", async () => {
    const card = await first();
    const c = await draft({ ...chat(words, "make the stop 40 points"), priors: [card] }, { ...BAND, timeframe: "15m", symbol: "SENSEX", params: { length: 50, mult: 3, stop_type: "points", stop_value: 40, target_type: "r", target_value: 2, direction: "long" } });
    expect(c.args).toMatchObject({ symbol: "NIFTY", timeframe: "5m", params: { length: 20, mult: 2, stop_value: 40, target_type: "mid", direction: "both" } });
    expect(c.changes).toEqual(["Stop size: 50 to 40"]);
  });
  it("moves the same rule to another index", async () => {
    const c = await draft({ ...chat(words, "now on sensex"), priors: [await first()] }, {});
    expect(c.args).toMatchObject({ market: "bse", symbol: "SENSEX", params: { stop_value: 50 } });
  });
  it("takes a hand edit over the words, says so, and keeps the card's id", async () => {
    const card = await first();
    const { args, edited } = applyEdits(card, { "params.stop_value": "30", "execution.cost_per_contract": "500", instrument: "SENSEX" });
    const c = await draft({ ...chat(words), edited, cardId: card.id }, args);
    expect(c).toMatchObject({ id: card.id, args: { market: "bse", symbol: "SENSEX", execution: { cost_per_contract: 500 }, params: { stop_value: 30 } }, problems: [] });
    expect(from(c, "Exit")).toBe("you set this");
    expect(from(c, "Instrument")).toBe("you set this");
  });
  it("lets later words replace a hand edit", async () => {
    const card = await first();
    const { args, edited } = applyEdits(card, { "params.stop_value": "30" });
    const mine = await draft({ ...chat(words), edited, cardId: card.id }, args);
    const c = await draft({ ...chat(words, "stop 70 points"), priors: [mine] }, {});
    expect(params(c).stop_value).toBe(70);
  });
  it("keeps a hand edit that later words do not touch", async () => {
    const card = await first();
    const { args, edited } = applyEdits(card, { "params.stop_value": "30" });
    const mine = await draft({ ...chat(words), edited, cardId: card.id }, args);
    const c = await draft({ ...chat(words, "long only"), priors: [mine] }, {});
    expect(params(c)).toMatchObject({ stop_value: 30, direction: "long" });
  });
  it.each([["params.stop_value", "-5"], ["params.stop_value", ""], ["params.stop_value", "abc"], ["timeframe", "banana"], ["instrument", "NOTHING"], ["params.length", "1"]])("does not let %s = '%s' run", async (key, value) => {
    const card = await first();
    const { args, edited } = applyEdits(card, { [key]: value });
    expect((await draft({ ...chat(words), edited, cardId: card.id }, args)).problems!.length).toBeGreaterThan(0);
  });
  it("ignores a setting that is not on the card", async () => {
    expect(() => applyEdits({ args: {}, fields: [] } as unknown as Card, { code: "import os" })).toThrow();
  });
});
