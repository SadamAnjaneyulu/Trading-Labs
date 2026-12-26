/**
 * Lets services/harness2/tune.py run the agent's Test questions with another system prompt.
 * Skipped unless HARNESS_JOB names a job file, so the normal test run makes no model call.
 * No tool runs: no backtest is made and no try is counted.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { it, vi } from "vitest";
import { agentEnv } from "@/lib/agentEnv";
import type { Provider } from "@/lib/agentProviders";
import { AI_SETTINGS, SYSTEM_PROMPT, configured, firstDecision } from "@/lib/agent";
import { CASES, LOOKED_UP } from "@/lib/modelCases";

vi.mock("server-only", () => ({}));

type Job = { out: string; provider?: Provider; cases?: number[]; system?: string };

const file = process.env.HARNESS_JOB;

it.skipIf(!file)("harness2 job", { timeout: 30 * 60_000 }, async () => {
  const job = JSON.parse(readFileSync(file!, "utf8")) as Job;
  const env = agentEnv();
  const results: unknown[] = [];
  for (const index of job.cases ?? []) {
    const test = CASES[index];
    const provider = job.provider ?? configured(env)[0];
    const ask = () => firstDecision(test.history, provider, env, LOOKED_UP, test.passes, fetch, undefined, [], job.system);
    let step = await ask();
    // Free models are often busy: wait out a limit or an outage a few times before giving up.
    for (let tries = 0; tries < 3 && ("waitMs" in step || ("error" in step && step.error !== "has no key set")); tries++) {
      await new Promise((r) => setTimeout(r, "waitMs" in step ? Math.min(step.waitMs, 60_000) : 15_000 * (tries + 1)));
      step = await ask();
    }
    // A limit or an outage is "not run", never a fail.
    if ("waitMs" in step) results.push({ index, error: "rate limited" });
    else if ("error" in step) results.push({ index, error: step.error });
    else results.push({ index, passed: test.passes(step), content: step.content, calls: step.calls });
  }
  writeFileSync(job.out, JSON.stringify({
    system: SYSTEM_PROMPT,
    cases: CASES.map((c) => ({ name: c.name, chat: c.history.map((m) => `${m.role}: ${m.content}`).join("\n") })),
    geminiModel: AI_SETTINGS.geminiModel,
    providers: configured(env),
    results,
  }));
});
