import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ engine: {} as Record<string, unknown>, db: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));

import type { Card } from "../card";
import { datesSaid, heldBackAsked } from "../draft";
import { chatAccess } from "../runAccess";
import { cardSettings, FROM_CARD, optionBuyAsked, optionRows, optionSettings, withoutCard, tradeEdit, type OptionSettings } from "../research/optionIdea";
import { notTested } from "../card";
import { rangeBars, setupsNamed, statedParams } from "../research/setups";
import { heldBackRow, monthsBefore, runTool, type ToolContext } from "../research/tools";

/**
 * The failures of 26 December, with the settings the free models really sent. The user's words are reworded, since
 * the repository may be shared.
 */
const GAP_ORB = "test the 15min range breakout on nifty and banknifty, only in the direction of the opening gap: on a gap up look for the long break and vice versa. entry on the 15min range break, sl is the opposite side of the range";
const HOLD = "Use the oldest data we have and keep the 2 newest years for out of sample. Treat as intraday";
const OPTION = "When nifty breaks the first 5min range in the next 1hr buy the ATM call if it breaks above and the ATM put if it breaks below. stoploss is the opposite side of the 5min range and target is 1.5x of the stop. Test on nifty";

const chat = (...texts: string[]) => {
  const a = chatAccess(texts.map((content) => ({ role: "user", content, note: "" })));
  return { userId: "u", via: "agent", draft: true, words: a.asked, pasted: a.pasted, latest: a.latest } satisfies ToolContext;
};
const params = (c: Card) => c.args.params as Record<string, unknown>;

beforeEach(() => {
  h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  h.db.oosLock = { findFirst: vi.fn(async () => ({ oosStart: new Date("2024-11-18T00:00:00Z") })) };
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [["nse", "NIFTY"], ["nse", "BANKNIFTY"]].map(([market, symbol]) => ({ market, symbol, timeframe: "1m" })), options: [] }));
  h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: {}, code_sha256: "" }));
});

describe("the words of a range breakout with the gap", () => {
  it("names a 15 minute range breakout without the word opening", () => {
    expect(setupsNamed(GAP_ORB)).toContain("opening_range_breakout");
    expect(rangeBars(GAP_ORB, 15)).toEqual({ bars: 1, minutes: 15 });
  });
  it("reads the gap's side, the stop and the range", () => {
    expect(statedParams("opening_range_breakout", GAP_ORB, 15).params).toMatchObject({ range_bars: 1, gap_filter: "with_gap", stop_type: "range" });
    expect(statedParams("opening_range_breakout", "test a 15min range breakout on nifty", 15).params).not.toHaveProperty("gap_filter");
  });
  it("puts the user's range on the card over the model's 40 bars, and leaves nothing untested", async () => {
    const sent = { market: "nse", symbol: "NIFTY", timeframe: "15m", template: "opening_range_breakout", params: { range_bars: 40, direction: "both", stop_type: "none" }, execution: { cost_per_contract: 60, slippage_points: 0.3 }, end: "2024-12-26" };
    const c = (await runTool(chat(GAP_ORB, HOLD), "test_idea", sent)).data as Card;
    expect(params(c)).toMatchObject({ range_bars: 1, gap_filter: "with_gap", stop_type: "range", intraday: true });
    expect(c.notTested).not.toContain("gap");
    expect(c.args.end).toBeUndefined();
    expect(c.args.execution).toBeUndefined();
    expect(c.rows.find((r) => r.label === "Held back")).toMatchObject({ value: expect.stringMatching(/^2024-11-18 to the newest day/) });
  });
});

describe("a held back length is not an end date", () => {
  it("reads 2 years out of sample as held back days, and real dates as dates", () => {
    expect(datesSaid(HOLD)).toBe(false);
    expect(heldBackAsked(HOLD)).toBe(24);
    expect(heldBackAsked("Keep the newest 1.5 years for out of sample.")).toBe(18);
    expect(datesSaid("test from 2021 and keep 2 years for out of sample")).toBe(true);
    expect(datesSaid("out of sample from Jan 2024")).toBe(true);
  });
  it("shows the instrument's split, and says when it is not the length asked for", () => {
    expect(heldBackRow("2024-11-18", 24, "2026-12-26").note).toBeUndefined();
    expect(heldBackRow("2025-06-01", 24, "2026-12-26").note).toMatch(/fixed from 2025-06-01/);
    expect(heldBackRow(null, 24).row).toMatchObject({ value: "the newest 2 years of days", from: "your words" });
    expect(monthsBefore("2026-12-22", 24)).toBe("2024-12-22");
  });
});

describe("an option buy", () => {
  it("is the option trade the option test runs, and a sale is not", () => {
    expect(optionBuyAsked(OPTION)).toBe(true);
    expect(optionBuyAsked("sell a straddle on nifty")).toBe(false);
  });
  it("takes its settings from the words and names every default", () => {
    const { settings, from, missing } = optionSettings(OPTION);
    expect(settings).toMatchObject({ underlying: "NIFTY", range_minutes: 5, window_minutes: 60, target_r: 1.5, direction: "both", gap_filter: "none" });
    expect(missing).toEqual([]);
    expect(from.window_minutes).toBe("your words");
    for (const k of ["signal_minutes", "expiry_day", "exit_time", "slippage_points", "capital"]) expect(from[k]).toMatch(/^filled in/);
  });
  it("is refused as a test of the index and drafted as an option card", async () => {
    await expect(runTool(chat(OPTION), "test_idea", { market: "nse", symbol: "NIFTY", timeframe: "5m", template: "opening_range_breakout", params: {} })).rejects.toMatchObject({ say: expect.stringMatching(/option test runs/) });
    const c = (await runTool(chat(OPTION, HOLD), "test_option_idea", { underlying: "BANKNIFTY", range_minutes: 15, target_r: 3 })).data as Card;
    expect(c.tool).toBe("test_option_idea");
    expect(params(c)).toMatchObject({ underlying: "NIFTY", range_minutes: 5, target_r: 1.5 });
    expect(c.problems).toEqual([]);
    expect(c.notTested.join(" ")).toMatch(/filled in: signal minutes/);
  });
  it("names a condition the option test cannot hold", async () => {
    const c = (await runTool(chat(`${OPTION} Only when above VWAP.`), "test_option_idea", {})).data as Card;
    expect(c.notTested.join(" ")).toMatch(/vwap/i);
  });
  it("keeps the index changed by hand on the card", async () => {
    const ctx = { ...chat(OPTION), edited: ["params.underlying"], cardId: "c1" };
    const c = (await runTool(ctx, "test_option_idea", { underlying: "NIFTY", params: { underlying: "BANKNIFTY" } })).data as Card;
    expect(params(c).underlying).toBe("BANKNIFTY");
  });
});

/** An option card the user copied from one chat and pasted into the next, with "test this", as on 26 December. */
const PASTED_CARD = `You
Trade (your words)
buy the at the money call on a close above the range, the put on a close below it, nearest expiry, one lot
Index (your words)
Nifty 50
Change
Opening range, minutes (your words)
5
Change
Break judged on bars of, minutes (filled in: breaks judged on bars as long as the range)
5
Change
Break must close within, minutes after the range (your words)
60
Change
Side (filled in: calls and puts)
Calls and puts
Change
Gap (filled in: any day)
Any day, either side
Change
Target, times the risk on the index (your words)
1.5
Change
On an expiry day (filled in: the expiring contract on expiry day)
Buy the expiring contract
Change
Sold by, India time (filled in: before the 15:25 square off)
15:20
Change
Slippage, premium points a fill (filled in: an assumption)
1
Change
Capital, rupees (filled in: for return and drawdown)
100000
Change
Stop (your words)
the other side of the range, on the index
Charges (published charges)
Zerodha's published option charges, Dec 2026 rates
Held back (desk rule: one split for each instrument)
2024-11-18 to the newest day, about 2.1 years test this`;

describe("an option card pasted back", () => {
  it("is read row by row, and each setting says it came from the pasted card", () => {
    expect(cardSettings(PASTED_CARD)).toMatchObject({ underlying: "NIFTY", range_minutes: 5, signal_minutes: 5, window_minutes: 60, target_r: 1.5, gap_filter: "none", exit_time: "15:20", capital: 100000 });
    const { settings, from, missing } = optionSettings(PASTED_CARD);
    expect(settings).toMatchObject({ range_minutes: 5, window_minutes: 60, target_r: 1.5 });
    expect(missing).toEqual([]);
    expect(from.range_minutes).toBe(FROM_CARD);
  });
  it("drafts a card that can run, with nothing listed as left out", async () => {
    const c = (await runTool(chat(PASTED_CARD), "test_option_idea", {})).data as Card;
    expect(params(c)).toMatchObject({ range_minutes: 5, window_minutes: 60, target_r: 1.5 });
    expect(c.problems).toEqual([]);
    expect(c.notTested.filter((x) => !/^Not in your words/.test(x))).toEqual([]);
  });
  it("never shows Run for a setting the test cannot read, such as a blank target or a 0 minute range", async () => {
    const noTarget = "When nifty breaks the first 5min range buy the ATM call if it breaks above and the ATM put if it breaks below. stoploss is the opposite side of the range";
    const ctx = { ...chat(noTarget), edited: ["params.target_r", "params.range_minutes"], cardId: "c1" };
    const c = (await runTool(ctx, "test_option_idea", { underlying: "NIFTY", params: { range_minutes: 0 } })).data as Card;
    expect(c.problems?.map((p) => p.field).sort()).toEqual(["params.range_minutes", "params.target_r"]);
    expect(c.rows.find((r) => r.label.startsWith("Target"))?.value).toBe("blank");
  });
});

describe("a pasted card's rows", () => {
  const asCard = (s: OptionSettings) => optionRows(s, {}).map((r) => `${r.label} (${r.from})\n${r.value}\nChange`).join("\n");
  const base = optionSettings(OPTION).settings;
  it("labels fixed trade and stop as fixed by the test", () => {
    const rows = optionRows(base, {});
    expect(rows.find((r) => r.label === "Trade")?.from).toBe("fixed by this test");
    expect(rows.find((r) => r.label === "Stop")?.from).toBe("fixed by this test");
  });
  
  it("come back as the same settings, whatever the labels and other values say", () => {
    const s = { ...base, underlying: "BANKNIFTY", direction: "short", slippage_points: 0 } as OptionSettings;
    expect(optionSettings(asCard(s)).settings).toMatchObject({ underlying: "BANKNIFTY", direction: "short", slippage_points: 0, range_minutes: 5, target_r: 1.5 });
  });
  it("of the newest card win over an older one in the same chat", () => {
    const later = asCard({ ...base, underlying: "BANKNIFTY", range_minutes: 15, signal_minutes: 15, target_r: 3 } as OptionSettings);
    expect(optionSettings(`${asCard(base)}\n${later}`).settings).toMatchObject({ underlying: "BANKNIFTY", range_minutes: 15, target_r: 3 });
  });
  it("are changed only by words written after the card, and a pasted stop the test cannot hold stays open", () => {
    expect(optionSettings(`target is 2R\n${PASTED_CARD}`).settings.target_r).toBe(1.5);
    expect(optionSettings(PASTED_CARD.replace("the other side of the range, on the index", "10 points")).missing).toContain("the stop at the other side of the range");
  });
  it("give way to a removed gap filter, and keep a value the test cannot use so the card can say so", async () => {
    const gapCard = PASTED_CARD.replace("Any day, either side", "Only the side of the opening gap");
    expect(optionSettings(`${gapCard}\nRemove gap filter and test it`).settings.gap_filter).toBe("none");
    expect(optionSettings(`${gapCard}\nDo not remove the gap filter`).settings.gap_filter).toBe("with_gap");
    const zero = PASTED_CARD.replace("(your words)\n60", "(your words)\n0");
    const c = (await runTool(chat(zero), "test_option_idea", {})).data as Card;
    expect(c.problems?.map((p) => p.field)).toContain("params.window_minutes");
  });
  it("block an index the test has no prices for, and check words typed into the Trade row", async () => {
    const sensex = PASTED_CARD.replace("(your words)\nNifty 50", "(your words)\nSENSEX");
    const s = await runTool(chat(sensex), "test_option_idea", {});
    expect((s.data as Card).problems?.map((p) => p.field)).toContain("params.underlying");
    const vwap = PASTED_CARD.replace("nearest expiry, one lot", "nearest expiry, one lot, only when above VWAP");
    expect(tradeEdit(vwap)).toMatch(/vwap/i);
    expect(tradeEdit(PASTED_CARD)).toBe("");
    const trail = PASTED_CARD.replace("the other side of the range, on the index", "the other side of the range, on the index, then trail the stop");
    expect(tradeEdit(trail)).toMatch(/trail/);
    expect(optionSettings(trail).missing).toContain("the stop at the other side of the range");
    const v = (await runTool(chat(vwap), "test_option_idea", {})).data as Card;
    expect(v.notTested?.join(" ")).toMatch(/vwap/i);
    const lots = (await runTool(chat(PASTED_CARD.replace("nearest expiry, one lot", "nearest expiry, one lot, use two lots instead")), "test_option_idea", {})).data as Card;
    expect(lots.notTested?.join(" ")).toMatch(/use two lots instead/);
    const plain = (await runTool(chat(PASTED_CARD), "test_option_idea", {})).data as Card;
    expect(plain.notTested?.join(" ") ?? "").not.toMatch(/Your words ask for/);
  });
  it("hold only what the words outside them do not ask to change", () => {
    expect(optionSettings(`${PASTED_CARD}\nUse a stop of 10 points instead`).missing).toContain("the stop at the other side of the range");
    expect(optionSettings(`${PASTED_CARD}\nUse a target of 20 points instead`).missing).toContain("the target");
  });
  it("are the only lines taken out of the words", () => {
    const words = "Buy ATM calls on the first 5 minute opening range breakout (only when above VWAP)\nStop at the other side of the range and target 2R";
    expect(withoutCard(words)).toBe(words);
  });
  it("leave a restriction typed outside the card on the list of what is not tested", async () => {
    const c = (await runTool(chat(`${PASTED_CARD}\nskip expiry days`), "test_option_idea", {})).data as Card;
    expect(c.notTested.join(" ")).toMatch(/expiry days/);
  });
});

describe("words that take a condition back", () => {
  it("are not listed as left out, but a rule that says no still is", () => {
    expect(notTested("ok remove gap filter and test it", "opening_range_breakout")).toEqual([]);
    expect(notTested("only when above vwap", "opening_range_breakout")).toEqual(["only when above vwap", "vwap"]);
    expect(notTested("no trades before 10:00", "opening_range_breakout")).toEqual(["before 10:00"]);
    expect(notTested("remove gap filter and only when price > 100", "opening_range_breakout")).toEqual(["only when price > 100"]);
    expect(notTested("Do not remove the VWAP filter", "opening_range_breakout")).toEqual(expect.arrayContaining(["vwap"]));
  });
});
