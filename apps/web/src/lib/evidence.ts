import type { AgentStep } from "@/lib/agent/types";
import { isCard } from "@/lib/card";

/** Tools that compute something new from market or trade data. A code check is not a test of an idea. */
const TESTS = new Set([
  "test_idea", "run_backtest", "validate_strategy", "run_checks", "time_of_day_profile", "order_book_study", "run_python_strategy", "train_ml_model",
  "series_stats", "score_trades", "run_funded_lab", "rerun_research_run", "get_run_trades", "study_condition", "compare_series",
]);
const QUEUED = new Set(["start_bulk_backtest", "submit_job"]);

export type Evidence =
  | { kind: "tested"; runIds: string[] }
  | { kind: "queued" }
  | { kind: "computed" }
  | { kind: "untested" };

/** What stands behind an answer, decided from the steps that ran and never from what the model wrote. */
export function evidence(steps: AgentStep[] = []): Evidence {
  // A drafted card has run nothing.
  const ok = steps.filter((s) => s.ok && !isCard(s.result));
  // A finished background job counts as whatever tool it ran, and only once it has a saved run.
  const ran = ok.filter((s) => TESTS.has(s.tool) || (s.tool === "get_job" && s.runId && TESTS.has((s.result as { tool?: string } | null)?.tool ?? "")));
  if (ran.length) return { kind: "tested", runIds: [...new Set(ran.flatMap((s) => (s.runId ? [s.runId] : [])))] };
  if (ok.some((s) => QUEUED.has(s.tool))) return { kind: "queued" };
  // The engine agent's code ran on stored data: a computation to check, not a tested strategy.
  return ok.some((s) => ["run_python", "backtest_intraday", "backtest_windows"].includes(s.tool)) ? { kind: "computed" } : { kind: "untested" };
}

/** What a result has not been checked for, so a single run is not read as proof of an edge. */
export function notChecked(tool: string, result: unknown): string | null {
  if (tool === "run_backtest") return "In sample only. Not run: out of sample test, overfitting checks, gates.";
  if (tool === "time_of_day_profile")
    return (result as { is_end?: string | null } | null)?.is_end
      ? "A bias study, not a strategy: no costs, trades or gates."
      : "In sample only, no out of sample split. A bias study, not a strategy: no costs, trades or gates.";
  if (tool === "study_condition") return "In sample only. A study, not a strategy: no costs, trades or gates.";
  if (tool === "compare_series") return "A correlation study, not a strategy: no costs, trades or gates.";
  if (tool === "series_stats") return "A statistics test, not a strategy: no costs, trades or gates.";
  return null;
}
