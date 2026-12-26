import { describe, expect, it } from "vitest";
import { runAgent } from "../agent";
import { refusedLesson, relevantLessons } from "../lessons";
import { ruleSoFar } from "../research/setups";

describe("lessons", () => {
  it("refuses a lesson about results", () => {
    for (const t of ["ORB on Nifty is profitable", "the best window is 15 minutes", "this setup had Sharpe 2", "it gives 30% annual return"])
      expect(refusedLesson(t)).toMatch(/not about what made money/);
  });
  it("accepts a lesson about reading a request", () => {
    expect(refusedLesson("5 min returns means study every 5 minute slot, not a strategy")).toBeNull();
  });
  it("sends only lessons close to the request, three at most", () => {
    const lessons = [
      { asked: "bias in BTC 5 minute returns", text: "study every slot" },
      { asked: "test opening range on Nifty", text: "range means first 15 minutes" },
    ];
    expect(relevantLessons(lessons, "Find a bias in ETH 5 minute returns")).toEqual(["study every slot"]);
    expect(relevantLessons(Array(5).fill(lessons[0]), "BTC 5 minute bias")).toHaveLength(3);
  });
});

describe("ruleSoFar", () => {
  it("lists only what the words plainly say, across messages", () => {
    expect(ruleSoFar(["Test an opening range breakout on Bank Nifty", "5 minute candles, long only, 50 point stop"]))
      .toBe("The user has said so far (a later message wins): instruments named: BANKNIFTY; bar size: 5m; direction: long only; stop: 50 points.");
  });
  it("says nothing for a single message or nothing plain", () => {
    expect(ruleSoFar(["Test Nifty 5 minute bars"])).toBeNull();
    expect(ruleSoFar(["hello", "yes"])).toBeNull();
  });
  it("reaches the model with the lessons, in the system message", async () => {
    let system = "";
    const f: typeof fetch = async (_u, init) => {
      system = JSON.parse(String(init?.body)).messages[1].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    };
    await runAgent([{ role: "user", content: "Look at Nifty" }, { role: "assistant", content: "Bars?" }, { role: "user", content: "5 minute bars" }],
      { GROQ_API_KEY: "k" }, async () => ({ forModel: "" }), f, undefined, undefined, undefined, undefined, undefined, ["slots, not a strategy"]);
    expect(system).toContain("instruments named: NIFTY; bar size: 5m");
    expect(system).toContain('"slots, not a strategy"');
  });
});
