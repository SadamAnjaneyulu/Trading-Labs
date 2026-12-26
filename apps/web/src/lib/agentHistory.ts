import { claimsResult, FROM_RUNS } from "./answer";
import { HIDDEN, RESULT_TOOLS } from "./blind";
import { isCard } from "./card";
import type { AgentStep } from "./agent/types";

/**
 * What an earlier answer did, in one short note the agent gets back with the chat. Without it a follow up such as
 * "now with a 2% stop" reached a model that no longer knew which run it was about. Pure.
 */
const id = (s: AgentStep) => {
  const job = s.ok && s.tool === "submit_job" ? (s.result as { id?: string } | undefined)?.id : undefined;
  return s.runId ? ` (run id ${s.runId})` : job ? ` (job id ${job})` : "";
};

export function stepsNote(steps?: AgentStep[]): string {
  if (!steps?.length) return "";
  // Every step keeps its line, so no run id is lost: a long answer gets shorter settings instead.
  const room = Math.min(600, Math.max(60, Math.floor(2400 / steps.length) - 120));
  const lines = steps.map((s) => {
    const { code: _code, ...args } = (s.args && typeof s.args === "object" ? s.args : {}) as Record<string, unknown>;
    const text = JSON.stringify(args);
    return `${s.tool} ${text.length > room ? `${text.slice(0, room)}...` : text}${isCard(s.result) ? " card drafted, not run" : ""}${s.ok ? "" : ` failed: ${(s.error ?? "").slice(0, room).replaceAll("\n", " ")}`}${id(s)}`;
  });
  return `\n\n[App note, not shown to the user. Tools used for this answer:\n${lines.join("\n")}]`;
}

/** Tools that test something new. Checks, trade lists and other looks at an earlier run stay with that run's idea. */
const NEW_TESTS = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model", "time_of_day_profile", "order_book_study", "start_bulk_backtest", "study_condition", "compare_series"]);
export const testedNew = (steps: AgentStep[] = []) => steps.some((s) => s.ok && NEW_TESTS.has(s.tool) && !isCard(s.result));

/**
 * What the model may still know in a chat: the newest test, the words that led to it and what was said since. Once a
 * later test has run, the earlier ones are gone, so an old result cannot shape the next idea.
 */
export function freshHistory<T extends { tested: boolean }>(rows: T[]): T[] {
  const tests = rows.flatMap((r, i) => (r.tested ? [i] : []));
  return tests.length < 2 ? rows : rows.slice(tests[tests.length - 2] + 1);
}

/**
 * A past message as the model gets it. An answer that carried results is replaced whole; the note keeps the rule and
 * the run id, so a follow up still knows what was tested.
 */
export function modelView(row: { role: string; content: string; note: string; tested: boolean }): string {
  if (row.role !== "assistant") return row.content + row.note;
  const results = row.tested || row.content.startsWith(FROM_RUNS) || claimsResult(row.content) ||
    row.note.split("\n").some((line) => RESULT_TOOLS.has(line.split(" ")[0]) && !line.includes("card drafted, not run") && !line.includes(" failed: "));
  return (results ? HIDDEN : row.content) + row.note;
}
