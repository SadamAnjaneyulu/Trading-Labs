import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain script without types.
import { readSkills, render } from "../../../scripts/build-skills.mjs";
import { runAgent, type ChatMessage, type ToolRunner } from "../agent";
import { MAX_CODE_CHECKS } from "../agent/loop";
import { opening } from "../agent/prompt";
import { SKILL_BODIES } from "../agent/skillBodies";
import { bodyOf, loadSkill, MAX_SKILL_CHARS, SKILL_IDS, skillNotes, type SkillId } from "../agent/skills";
import { readFileSync } from "node:fs";

type Read = { id: string; description: string; body: string };
const files = readSkills() as Read[];

describe("skills as SKILL.md files", () => {
  it("has one SKILL.md for every skill, and no other", () => {
    expect(files.map((f) => f.id).sort()).toEqual([...SKILL_IDS].sort());
  });
  it("matches the generated module, so an edit needs npm run skills", () => {
    expect(readFileSync(new URL("../agent/skillBodies.ts", import.meta.url), "utf8")).toBe(render(files));
    expect(Object.keys(SKILL_BODIES).sort()).toEqual([...SKILL_IDS].sort());
  });
  it("keeps every skill short, described, and free of dashes", () => {
    for (const f of files) {
      expect(f.description.length, f.id).toBeGreaterThan(20);
      expect(f.description.length, f.id).toBeLessThanOrEqual(1024);
      expect(f.body.length, f.id).toBeLessThanOrEqual(1_300);
      expect(`${f.description}${f.body}`, f.id).not.toMatch(/\u2014|\u2013| - /);
    }
  });
  it("sends a skill's steps when the model loads it", () => {
    const loaded: SkillId[] = [];
    expect(loadSkill(loaded, { skill: "options" })).toContain("Selling options");
  });
  it("puts the steps of the skills a question starts with into the request, within the cap", () => {
    const notes = skillNotes(["test", "options", "code"]);
    expect(notes.length).toBeLessThanOrEqual(MAX_SKILL_CHARS + 100);
    expect(notes).toContain("[options skill]");
    const msgs = opening([{ role: "user", content: "buy the atm call" }], new Date(), undefined, [], undefined, ["test", "options"]);
    expect(msgs.some((m) => m.role === "system" && m.content.includes(bodyOf("options")))).toBe(true);
  });
});

describe("the code fix loop", () => {
  const call = (n: number) => new Response(JSON.stringify({ choices: [{ message: { content: "", tool_calls: [{ id: `c${n}`, type: "function", function: { name: "check_strategy_code", arguments: JSON.stringify({ code: `def strategy(bars, ex):\n    return []  # ${n}` }) } }] }, finish_reason: "tool_calls" }] }), { status: 200 });
  it("stops after a first check and two fixes that fail, and shows the last errors", async () => {
    let n = 0;
    const fetcher = (async () => call(n++)) as unknown as typeof fetch;
    const tools: ToolRunner = async () => ({ forModel: "The code check failed.", forUser: { ok: false, errors: [`error ${n}`] } });
    const history: ChatMessage[] = [{ role: "user", content: "Write python code for my rule and check it" }];
    const r = await runAgent(history, { GROQ_API_KEY: "k" }, tools, fetcher, undefined, async () => {});
    expect(n).toBe(MAX_CODE_CHECKS);
    expect(r.ok && r.text).toMatch(/failed its check 3 times/);
    expect(r.ok && r.text).toContain(`error ${MAX_CODE_CHECKS}`);
  });
});
