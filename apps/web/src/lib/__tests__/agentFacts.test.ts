import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../agent";
import { FACTS_CHARS, settledFacts, trimHistory } from "../agent/memory";
import { opening } from "../agent/prompt";

const note = (...lines: string[]) => `Done.\n\n[App note, not shown to the user. Tools used for this answer:\n${lines.join("\n")}]`;
const u = (content: string): ChatMessage => ({ role: "user", content });
const a = (content: string): ChatMessage => ({ role: "assistant", content });

describe("settled facts", () => {
  const long: ChatMessage[] = [
    u("Test a 15 minute opening range breakout on Bank Nifty 5 minute bars, long only, target 2x the stop"),
    a(note('test_idea {"symbol":"BANKNIFTY","timeframe":"5m","template":"opening_range_breakout"} card drafted, not run')),
    ...Array.from({ length: 30 }, (_, i) => [u(`question ${i} about something else ${"words ".repeat(200)}`), a(`answer ${i} ${"text ".repeat(200)}`)]).flat(),
    u("ok run it"),
  ];
  it("keeps the rule and the waiting card after the messages that said them are cut", () => {
    expect(trimHistory(long).some((m) => m.content.includes("BANKNIFTY"))).toBe(false);
    const f = settledFacts(long);
    expect(f).toMatch(/BANKNIFTY/);
    expect(f).toMatch(/long only/);
    expect(f).toMatch(/newest card is waiting, not run: test_idea/);
    expect(f.length).toBeLessThanOrEqual(FACTS_CHARS + 3);
  });
  it("names runs by id, never a result, and drops the card once a run started", () => {
    const h = [...long, a(note('test_idea {"symbol":"BANKNIFTY"} (run id run1)')), a("Sharpe 2.4, profit factor 1.9")];
    const f = settledFacts(h);
    expect(f).toContain("test_idea(run id run1)");
    expect(f).not.toMatch(/waiting/);
    expect(f).not.toMatch(/Sharpe|2\.4|1\.9/);
  });
  it("keeps the newest refusal", () => {
    expect(settledFacts([u("sell the call"), a(note("test_option_idea {} failed: selling options cannot be backtested yet"))])).toMatch(/refusal: selling options/);
  });
  it("rides with the request", () => {
    const msgs = opening(trimHistory(long), new Date(), undefined, [], undefined, [], "", settledFacts(long));
    expect(msgs[1].content).toMatch(/BANKNIFTY/);
  });
});
