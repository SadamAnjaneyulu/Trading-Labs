import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ engine: {} as Record<string, unknown>, db: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/engine", () => ({ engine: h.engine, EngineError: class extends Error {} }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_u: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/turns", () => ({ inTurn: (_u: string, _k: string, _t: number, fn: () => unknown) => fn() }));

import type { Card } from "../card";
import { cardFromWords, deskRoute, PASTED_CARD_READ } from "../agent/desk";
import { foundGaps } from "../agent/review";
import { lastOptionAsk } from "../research/optionIdea";
import { datesSaid, heldBackAsked } from "../draft";
import { chatAccess } from "../runAccess";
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
beforeEach(() => {
  h.db.instrument = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) };
  h.db.oosLock = { findFirst: vi.fn(async () => ({ oosStart: new Date("2024-11-18T00:00:00Z") })) };
  h.engine.lakeHoldings = vi.fn(async () => ({ series: [["nse", "NIFTY"], ["nse", "BANKNIFTY"]].map(([market, symbol]) => ({ market, symbol, timeframe: "1m" })), options: [] }));
  h.engine.codeCheck = vi.fn(async () => ({ ok: true, errors: [], warnings: [], params: {}, code_sha256: "" }));
});

const run = async (...texts: string[]) => (await runTool(chat(...texts), "test_option_idea", {})).data as Card;
const runWith = async (args: object, ...texts: string[]) => (await runTool(chat(...texts), "test_option_idea", args)).data as Card;
const row = (c: Card, label: string) => c.rows.find((r) => r.label === label)?.value;
const fields = (c: Card) => (c.problems ?? []).map((p) => p.field);
const canRun = (c: Card) => !(c.problems ?? []).length;
const swap = (label: string, value: string) => PASTED_CARD.replace(new RegExp(`(${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\([^)]*\\)\\n)[^\\n]*`), `$1${value}`);

describe("audit A: the pasted card from the 26 Dec chat", () => {
  it("A1 card + test this: every row read back, runnable, nothing flagged from labels", async () => {
    const c = await run(PASTED_CARD);
    expect(canRun(c)).toBe(true);
    expect(params(c)).toMatchObject({ underlying: "NIFTY", range_minutes: 5, signal_minutes: 5, window_minutes: 60, target_r: 1.5, exit_time: "15:20", slippage_points: 1, capital: 100000 });
    expect((c.notTested ?? []).filter((n) => !/^Not in your words/.test(n))).toEqual([]);
  });
  it("A2 the model sends the bad settings it sent that day: the card still comes from the paste", async () => {
    const c = await runWith({ underlying: "NIFTY", params: { range_minutes: 0, window_minutes: 375, target_r: undefined } }, PASTED_CARD);
    expect(params(c)).toMatchObject({ range_minutes: 5, window_minutes: 60, target_r: 1.5 });
  });
  it("A3 blank target blocks Run", async () => expect(fields(await run(swap("Target, times the risk on the index", "")))).toContain("params.target_r"));
  it("A4 range 0 blocks Run", async () => expect(fields(await run(swap("Opening range, minutes", "0")))).toContain("params.range_minutes"));
  it("A5 window 0 blocks Run", async () => expect(fields(await run(swap("Break must close within, minutes after the range", "0")))).toContain("params.window_minutes"));
  it("A6 window 500 blocks Run", async () => expect(fields(await run(swap("Break must close within, minutes after the range", "500")))).toContain("params.window_minutes"));
  it("A7 sell time after the close blocks Run", async () => expect(fields(await run(swap("Sold by, India time", "15:45")))).toContain("params.exit_time"));
  it("A8 sell time before the open blocks Run", async () => expect(fields(await run(swap("Sold by, India time", "09:05")))).toContain("params.exit_time"));
  it("A9 sell time written as text blocks Run", async () => expect(fields(await run(swap("Sold by, India time", "3:20 pm")))).toContain("params.exit_time"));
  it("A10 zero slippage is a real setting", async () => { const c = await run(swap("Slippage, premium points a fill", "0")); expect(canRun(c)).toBe(true); expect(params(c).slippage_points).toBe(0); });
  it("A11 negative slippage blocks Run", async () => expect(fields(await run(swap("Slippage, premium points a fill", "-1")))).toContain("params.slippage_points"));
  it("A12 a choice typed wrong blocks Run", async () => expect(fields(await run(swap("Side", "Only calls please")))).toContain("params.direction"));
  it("A13 Sensex blocks Run", async () => expect(fields(await run(swap("Index", "SENSEX")))).toContain("params.underlying"));
  it("A14 Nifty Bank is read", async () => expect(params(await run(swap("Index", "Nifty Bank"))).underlying).toBe("BANKNIFTY"));
  it("A15 Windows line endings", async () => { const c = await run(PASTED_CARD.replaceAll("\n", "\r\n")); expect(canRun(c)).toBe(true); expect(params(c)).toMatchObject({ range_minutes: 5, target_r: 1.5 }); });
  it("A16 two cards, the newest wins", async () => expect(params(await run(PASTED_CARD, swap("Target, times the risk on the index", "2"))).target_r).toBe(2));
  it("A17 capital with commas", async () => expect(params(await run(swap("Capital, rupees", "1,00,000"))).capital).toBe(100000));
});

describe("audit B: changes typed after the card", () => {
  const gapCard = swap("Gap", "Only the side of the opening gap");
  it("B1 Ok bro remove gap filter and test it", async () => { const c = await run(gapCard, "Ok bro remove gap filter and test it"); expect(params(c).gap_filter).toBe("none"); expect(c.notTested?.join(" ") ?? "").not.toMatch(/filter and test it/); });
  it("B2 do not remove the gap filter", async () => expect(params(await run(`${gapCard}\nDo not remove the gap filter`)).gap_filter).toBe("with_gap"));
  it("B3 only on gap days", async () => expect(params(await run(`${PASTED_CARD}\nonly trade in the direction of the gap`)).gap_filter).toBe("with_gap"));
  it("B4 target 2R", async () => expect(params(await run(`${PASTED_CARD}\nmake the target 2R`)).target_r).toBe(2));
  it("B5 15 minute range", async () => expect(params(await run(`${PASTED_CARD}\nuse the first 15 min range`)).range_minutes).toBe(15));
  it("B6 7 minute range with 5 minute bars", async () => expect(fields(await run(`${PASTED_CARD}\nuse the first 7 min range`))).toContain("params.signal_minutes"));
  it("B7 stop in points", async () => expect(canRun(await run(`${PASTED_CARD}\nstop loss 20 points`))).toBe(false));
  it("B8 vwap filter", async () => expect((await run(`${PASTED_CARD}\nonly when price is above vwap`)).notTested?.join(" ")).toMatch(/vwap/i));
  it("B9 calls only", async () => expect(params(await run(`${PASTED_CARD}\ncalls only`)).direction).toBe("long"));
  it("B10 within 30 minutes", async () => expect(params(await run(`${PASTED_CARD}\nbreak must happen in the next 30 min`)).window_minutes).toBe(30));
  it("B11 Bank Nifty instead", async () => expect(params(await run(`${PASTED_CARD}\ntest it on banknifty`)).underlying).toBe("BANKNIFTY"));
  it("B12 two lots in the Trade row", async () => expect((await run(PASTED_CARD.replace("one lot", "two lots"))).notTested?.join(" ")).toMatch(/two lots/));
  it("B13 trailing in the Stop row", async () => expect(canRun(await run(PASTED_CARD.replace("on the index\n", "on the index, trail it\n")))).toBe(false));
});

describe("audit C: plain words, no card", () => {
  it("C1 the original idea", async () => { const c = await run(OPTION); expect(canRun(c)).toBe(true); expect(params(c)).toMatchObject({ underlying: "NIFTY", range_minutes: 5, window_minutes: 60, target_r: 1.5 }); });
  it("C2 the idea then remove gap filter", async () => { const c = await run(OPTION, "Ok bro remove gap filter and test it"); expect(params(c).gap_filter).toBe("none"); expect(c.notTested?.join(" ") ?? "").not.toMatch(/filter/); });
  it("C3 no target", async () => expect(fields(await run("nifty 5 min range breakout, buy atm call above and put below, stop other side of the range"))).toContain("params.target_r"));
  it("C4 no range length", async () => expect(fields(await run("nifty range breakout buy atm call put, stop other side of the range, target 2R"))).toContain("params.range_minutes"));
  it("C5 Sensex", async () => expect(fields(await run("sensex 5 min range breakout buy atm call above put below, stop other side of the range, target 2R"))).toContain("params.underlying"));
  it("C6 a time rule", async () => expect((await run(`${OPTION} no trades before 10:00`)).notTested?.join(" ")).toMatch(/10:00/));
  it("C7 a 1 hour range", async () => expect(params(await run("nifty first 1 hour range breakout buy atm call above put below, stop other side of the range, target 1.5R")).range_minutes).toBe(60));
});

describe("audit D: the route and the second reader", () => {
  const card = { kind: "card", id: "c", tool: "test_option_idea", args: {}, rows: [], fields: [], problems: [], notTested: [], words: "" } as unknown as Card;
  const tools = (seen: string[]) => async (name: string) => {
    seen.push(name);
    if (name === "test_idea") throw Object.assign(new Error("x"), { say: "Not run yet: this is an option buy, which the option test runs." });
    return { forModel: "card", forUser: card };
  };
  it("D1 a pasted card is drafted without a model", async () => {
    const seen: string[] = [], steps: never[] = [];
    const history = [{ role: "user" as const, content: `${PASTED_CARD}\ntest this` }];
    const r = await deskRoute(history, history, tools(seen), () => {}, steps, async () => false);
    expect("reply" in r && r.reply.ok && r.reply.text).toContain(PASTED_CARD_READ);
    expect(seen).toEqual(["test_option_idea"]);
  });
  it("D2 a change to a waiting option card lands on the option card, not a refusal", async () => {
    const seen: string[] = [];
    const r = await cardFromWords("why", tools(seen), () => {}, []);
    expect(r && r.ok ? r.text : "").not.toMatch(/Nothing ran/);
    expect(r?.ok).toBe(true);
    expect(seen).toEqual(["test_idea", "test_option_idea"]);
  });
  it("D3 the second reader cannot quote a pasted card's own labels as missing", () => {
    const c = { ...card, words: `${PASTED_CARD}\nremove the gap filter` };
    expect(foundGaps(JSON.stringify({ missing: ["Break must close within, minutes after the range", "Sold by, India time"] }), c)).toEqual([]);
  });
  it("D4 the second reader still keeps a real request typed after the card", () => {
    const c = { ...card, words: `${PASTED_CARD}\nonly on mondays` };
    expect(foundGaps(JSON.stringify({ missing: ["only on mondays"] }), c)).toEqual(["only on mondays"]);
  });
});

describe("audit E: the three same results of 26 Dec", () => {
  const SELL = "What we do selling insterd of buying I mean sell call when downside breakout and vice versa";
  it("E1 a later ask to sell is a sell, though the buy came first", () => {
    expect(lastOptionAsk([OPTION, SELL, "Yes you are correct A and B go ahead"].join("\n"))).toBe("sell");
    expect(lastOptionAsk(OPTION)).toBe("buy");
  });
  it("E2 the sell is refused, not drafted as the old buy", async () => {
    await expect(runTool(chat(OPTION, SELL, "Yes you are correct A and B go ahead"), "test_option_idea", {})).rejects.toMatchObject({ say: expect.stringMatching(/selling options cannot be backtested/) });
  });
  it("E3 a card pasted after the sell is a buy again", async () => expect(canRun(await run(SELL, PASTED_CARD))).toBe(true));
  it("E4 the same settings run before are named on the card", async () => {
    h.db.searchRun = { findFirst: vi.fn(async () => ({ id: "cmy3vjqzt0001js08o71bdiuf", createdAt: new Date("2026-12-26T03:43:17Z") })) };
    const c = await run(PASTED_CARD);
    expect(row(c, "Ran before")).toMatch(/cmy3vjqzt0001js08o71bdiuf on 2026-12-26/);
    const where = ((h.db.searchRun as { findFirst: ReturnType<typeof vi.fn> }).findFirst).mock.calls[0][0].where;
    expect(where.grid.equals).toMatchObject({ range_minutes: 5, window_minutes: 60, target_r: 1.5, gap_filter: "none", held_back_from: "2024-11-18", lot: 65 });
  });
  it("E5 a new setting is a new test", async () => {
    h.db.searchRun = { findFirst: vi.fn(async () => null) };
    expect(row(await run(PASTED_CARD), "Ran before")).toBeUndefined();
  });
});
