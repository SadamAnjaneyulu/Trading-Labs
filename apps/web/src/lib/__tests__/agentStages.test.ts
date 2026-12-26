import { AI_SETTINGS } from "../agent/settings";
import { describe, expect, it } from "vitest";
import type { Card } from "../card";
import { earlierNote, EARLIER_CHARS, trimHistory } from "../agent/memory";
import { cardReviewer, foundGaps, NOT_ON_CARD, quotes, reviewText, withGaps } from "../agent/review";
import { AGENT_TOOLS, loadSkill, offeredTools, SKILLS, startingSkills, type SkillId } from "../agent/skills";
import { NOTHING_RAN, NUDGE_RAN, NUDGE_SCOPE, verify, type VerifyState } from "../agent/gates";
import { TOOL_NAMES } from "../research/specs";

const card = (words: string, notTested: string[] = []): Card => ({
  kind: "card", id: "c1", tool: "test_idea", args: { market: "nse", symbol: "NIFTY", template: "opening_range_breakout" }, words,
  rows: [{ label: "Entry", value: "break of the 15 minute range", from: "your words" }, { label: "Exit", value: "stop at the range, target 2R", from: "your words" }],
  notTested,
});

describe("route: skills", () => {
  it("reaches every research tool through some skill, each tool once", () => {
    expect([...new Set(AGENT_TOOLS)].sort()).toEqual([...TOOL_NAMES].sort());
    expect(new Set(AGENT_TOOLS).size).toBe(AGENT_TOOLS.length);
  });

  it("starts with the skill the words ask for", () => {
    expect(startingSkills("", "test ATM call buys on a nifty range break")).toContain("options");
    expect(startingSkills("", "train a gradient boosted model on nifty returns")).toContain("ml");
    expect(startingSkills("", "run all combinations, thousands of them")).toContain("bulk");
    expect(startingSkills("", "go past the failed step on run r1")).toContain("checks");
    expect(startingSkills("", "what does the 5 minute ORB on NIFTY look like")).toEqual(["test"]);
  });

  it("sends only the loaded skills and offers the rest by name", () => {
    const tools = offeredTools(["test", "options"], false).map((t) => t.function.name);
    expect(tools).toEqual(expect.arrayContaining(["test_idea", "list_market_data", ...SKILLS.options.tools, "use_skill"]));
    expect(tools).not.toContain("train_ml_model");
    const use = offeredTools(["test"], false).find((t) => t.function.name === "use_skill")!;
    expect(use.function.description).toContain("ml (");
  });

  it("loads a skill by name, and says which exist when the name is wrong", () => {
    const loaded: SkillId[] = ["test"];
    expect(loadSkill(loaded, { skill: "paper" })).toContain("paper_order");
    expect(loaded.at(-1)).toBe("paper");
    expect(loadSkill(loaded, { skill: "nope" })).toContain("no such skill");
  });
});

describe("memory", () => {
  it("keeps the user's earlier requests in a short note when the chat is cut", () => {
    const history = [
      { role: "user" as const, content: "First ask about BANKNIFTY gaps. ".repeat(20) },
      { role: "assistant" as const, content: "x".repeat(AI_SETTINGS.maxInputChars) },
      { role: "user" as const, content: "Now test it" },
    ];
    const kept = trimHistory(history);
    const note = earlierNote(history, kept);
    expect(kept.every((m) => !m.content.startsWith("First ask"))).toBe(true);
    expect(note).toContain("First ask about BANKNIFTY gaps");
    expect(note.length).toBeLessThanOrEqual(EARLIER_CHARS + 60);
  });

  it("adds nothing when the whole chat fits, and never an answer", () => {
    const history = [{ role: "user" as const, content: "hi" }, { role: "assistant" as const, content: "Sharpe 3.1" }, { role: "user" as const, content: "ok" }];
    expect(earlierNote(history, trimHistory(history))).toBe("");
  });
});

describe("verify", () => {
  const s: VerifyState = { nudged: false, rescoped: false, reminded: false, last: false, anyStep: false, testedNew: false, queued: false };
  const r = { reminder: null, everyStock: false, scope: "SCOPE", nothingRan: NOTHING_RAN, mayNudge: false };
  const nifty = [{ role: "user" as const, content: "nifty returns by hour" }];

  it("asks once more when a market question is called off topic, then gives the desk's refusal", () => {
    expect(verify({ content: "OUT_OF_SCOPE", calls: 0 }, nifty, s, r)).toEqual({ do: "nudge", note: NUDGE_SCOPE, mark: "rescoped" });
    expect(verify({ content: "OUT_OF_SCOPE", calls: 0 }, nifty, { ...s, rescoped: true }, r)).toEqual({ do: "say", text: "SCOPE" });
  });

  it("never lets a reply say a test is running when none started", () => {
    expect(verify({ content: "I am now running the backtest.", calls: 0 }, nifty, s, r)).toEqual({ do: "nudge", note: NUDGE_RAN, mark: "reminded" });
    expect(verify({ content: "I am now running the backtest.", calls: 0 }, nifty, { ...s, reminded: true }, r)).toEqual({ do: "say", text: NOTHING_RAN });
  });

  it("acts on tool calls and answers with words otherwise", () => {
    expect(verify({ content: "", calls: 1 }, nifty, s, r)).toEqual({ do: "act" });
    expect(verify({ content: "Here is how it works.", calls: 0 }, nifty, s, r)).toEqual({ do: "answer" });
    expect(verify({ content: "", calls: 1 }, nifty, { ...s, last: true }, r)).toEqual({ do: "answer" });
  });
});

describe("verify: the card review", () => {
  const words = "15 minute opening range breakout on NIFTY, stop at the range, target 2R, only on Thursdays after 10:30";

  it("keeps only quotes of the user's own words that the card does not already hold or list", () => {
    const reply = '{"missing": ["only on Thursdays", "after 10:30", "skip days with VIX above 20", "target 2R"]}';
    const c = card(words, ["thursdays"]);
    expect(foundGaps(reply, c)).toEqual(["after 10:30"]);
  });

  it("counts a reply that is not the JSON asked for as no review, and an empty list as nothing missing", () => {
    expect(foundGaps("Looks fine to me.", card(words))).toBeNull();
    expect(foundGaps('{"missing": "after 10:30"}', card(words))).toBeNull();
    expect(foundGaps('{"missing": []}', card(words))).toEqual([]);
  });

  it("reads a quote with its words in another order only when nearly all of them are the user's", () => {
    expect(quotes(words, "Thursdays only")).toBe(true);
    expect(quotes(words, "Fridays only")).toBe(false);
  });

  it("sends the card and the user's words, and never a result", () => {
    const text = reviewText(card(words));
    expect(text).toContain(words);
    expect(text).toContain("Entry: break of the 15 minute range");
  });

  it("puts what it found on the card's list of what is not tested", () => {
    expect(withGaps(card(words), ["after 10:30"]).notTested).toEqual([`${NOT_ON_CARD} "after 10:30"`]);
    const same = card(words);
    expect(withGaps(same, [])).toBe(same);
  });

  it("asks Groq's smaller model first, and says so when no model could review", async () => {
    const urls: string[] = [];
    const bodies: { model: string }[] = [];
    const f: typeof fetch = async (u, init) => {
      urls.push(String(u));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"missing": ["after 10:30"]}' }, finish_reason: "stop" }] }), { status: 200 });
    };
    expect(await cardReviewer({ GROQ_API_KEY: "k", GEMINI_API_KEY: "g" }, f)(card(words))).toEqual(["after 10:30"]);
    expect(bodies[0].model).toBe("openai/gpt-oss-20b");
    const down: typeof fetch = async () => new Response("{}", { status: 503 });
    expect(await cardReviewer({ GROQ_API_KEY: "k" }, down)(card(words))).toBeNull();
    expect(await cardReviewer({}, f)(card(words))).toBeNull();
  });
});
