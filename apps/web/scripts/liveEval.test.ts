/**
 * The nightly test of the live free models: every Test question in modelCases.ts, once, on each model that has a key.
 * Skipped unless LIVE_EVAL is 1, so the normal test run makes no model call. No tool runs: no backtest is made and no
 * try is counted. With DATABASE_URL set, each call is counted in AgentCall under its case, so Settings > Agent models
 * shows the scores and the test never takes more than its share of a day's free allowance.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { agentEnv } from "@/lib/agentEnv";
import { providerName, type Provider } from "@/lib/agentProviders";
import { configured, firstDecision } from "@/lib/agent";
import { CASES, LOOKED_UP, storedName } from "@/lib/modelCases";

vi.mock("server-only", () => ({}));

type Result = { provider: Provider; name: string; passed?: boolean; skipped?: string; did?: string };

it.skipIf(process.env.LIVE_EVAL !== "1")("live models answer the Test questions", { timeout: 5 * 60 * 60_000 }, async () => {
  const env = agentEnv();
  const wanted = (process.env.PROVIDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const providers = configured(env).filter((p) => !wanted.length || wanted.includes(p));
  const { dbMeter } = process.env.DATABASE_URL ? await import("@/lib/meterDb") : { dbMeter: undefined };
  const { db } = process.env.DATABASE_URL ? await import("@/lib/db") : { db: undefined };
  const results: Result[] = [];
  for (const provider of providers) {
    for (const test of CASES) {
      let row: number | undefined;
      const meter = dbMeter?.(storedName(test.name, false), (id) => { row = id; });
      const step = await firstDecision(test.history, provider, env, LOOKED_UP, test.passes, fetch, meter);
      // A limit or an outage is "not run", never a fail: the model was not asked.
      if ("waitMs" in step) results.push({ provider, name: test.name, skipped: "at its free limit" });
      else if ("error" in step) results.push({ provider, name: test.name, skipped: step.error });
      else {
        const passed = test.passes(step);
        if (row !== undefined) await db?.agentCall.update({ where: { id: row }, data: { passed } }).catch(() => null);
        const did = step.calls[0] ? `${step.calls[0].name} ${JSON.stringify(step.calls[0].args)}` : step.content;
        results.push({ provider, name: test.name, passed, did: did.replace(/\s+/g, " ").slice(0, 160) });
      }
    }
  }
  writeFileSync(process.env.LIVE_EVAL_OUT ?? "live-eval.json", JSON.stringify(results, null, 2));
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const cell = (s: string) => s.replaceAll("|", "/");
    const rows = results.map((r) => `| ${providerName(r.provider)} | ${cell(r.name)} | ${r.skipped ? `not run: ${cell(r.skipped)}` : r.passed ? "pass" : "FAIL"} | ${cell(r.did ?? "")} |`);
    const ran = results.filter((r) => !r.skipped), passed = ran.filter((r) => r.passed);
    appendFileSync(summary, [`### Live models: ${passed.length} of ${ran.length} passed, ${results.length - ran.length} not run`, "", "| Model | Question | Result | What it did |", "|---|---|---|---|", ...rows, ""].join("\n"));
  }
  // Every case is behaviour the desk needs, so one failure turns the run red and GitHub sends its usual email.
  expect(results.filter((r) => r.passed === false).map((r) => `${r.provider}: ${r.name}`)).toEqual([]);
});
