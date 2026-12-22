import type { AgentStep } from "./ai";

/**
 * What an earlier answer did, in one short note the agent gets back with the chat. Without it a follow up such as
 * "now with a 2% stop" reached a model that no longer knew which run it was about. Pure.
 */
export function stepsNote(steps?: AgentStep[]): string {
  if (!steps?.length) return "";
  const lines = steps.map((s) => {
    const { code: _code, ...args } = (s.args && typeof s.args === "object" ? s.args : {}) as Record<string, unknown>;
    const text = JSON.stringify(args);
    return `${s.tool} ${text.length > 600 ? `${text.slice(0, 600)}...` : text}${s.ok ? "" : ` failed: ${(s.error ?? "").slice(0, 200)}`}${s.runId ? ` (run id ${s.runId})` : ""}`;
  });
  return `\n\n[App note, not shown to the user. Tools used for this answer:\n${lines.join("\n").slice(0, 2500)}]`;
}

/** Tools that test something new. Checks, trade lists and other looks at an earlier run stay with that run's idea. */
const NEW_TESTS = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model", "time_of_day_profile", "order_book_study", "start_bulk_backtest"]);
export const testedNew = (steps: AgentStep[] = []) => steps.some((s) => s.ok && NEW_TESTS.has(s.tool));

/**
 * What the model may still know in a chat: the newest test, the words that led to it and what was said since. Once a
 * later test has run, the earlier ones are gone, so an old result cannot shape the next idea.
 */
export function freshHistory<T extends { tested: boolean }>(rows: T[]): T[] {
  const tests = rows.flatMap((r, i) => (r.tested ? [i] : []));
  return tests.length < 2 ? rows : rows.slice(tests[tests.length - 2] + 1);
}
