/**
 * The agent never sees what a test found. A model that reads a result can bend the next idea to fit it, so the desk
 * writes every result itself and the model is told only that it was shown. Pure.
 */
import { isCard } from "./card";

/** Tools whose answer carries test results. Market studies have no entry or exit and are not among them. */
export const RESULT_TOOLS = new Set([
  "test_idea", "run_checks", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model", "get_research_run",
  "get_run_trades", "rerun_research_run", "get_bulk_backtest", "get_job", "score_trades", "run_funded_lab", "get_option_idea",
]);

/** A card has run nothing, and a job still waiting has no result. */
export function carriesResult(tool: string, data: unknown, runId?: string): boolean {
  if (!RESULT_TOOLS.has(tool) || !data || isCard(data)) return false;
  return tool !== "get_job" || Boolean(runId) || (data as { status?: unknown } | null | undefined)?.status === "done";
}

export const BLIND_NOTE = "Done. The desk shows this result to the user on screen and writes why a test failed. You are never given result numbers. Do not describe, judge or guess the result, and do not suggest a change.";
export const HIDDEN = "(The desk showed test results on screen here. You were not given them.)";
