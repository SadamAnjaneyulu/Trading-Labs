/**
 * Which tools go with one model request. Groq's free plan cannot take the whole list at once, so the agent
 * starts with the common ones and loads other groups when it needs them. Pure.
 */
import { agentTools } from "./agentSchema";
import { estimateTokens } from "./agentTokens";
import { TOOL_NAMES, type ToolName } from "./research/specs";

export const BASE_TOOLS = ["list_market_data", "test_idea"] as const satisfies readonly ToolName[];

export const TOOL_GROUPS = {
  backtest: ["run_backtest", "time_of_day_profile", "list_instruments"],
  validate: ["validate_strategy", "run_checks"],
  code: ["check_strategy_code", "run_python_strategy", "get_example_code"],
  code_files: ["save_strategy_code", "read_strategy_code", "edit_strategy_code"],
  study: ["study_condition", "order_book_study", "series_stats", "list_templates"],
  results: ["list_research_runs", "get_research_run", "get_run_trades", "score_trades", "rerun_research_run"],
  strategies: ["list_strategies", "get_strategy", "save_strategy"],
  compare: ["compare_series"],
  ml: ["train_ml_model"],
  bulk: ["start_bulk_backtest", "get_bulk_backtest"],
  jobs: ["estimate_run", "submit_job", "get_job", "cancel_job"],
  lock: ["set_oos_lock"],
  paper: ["list_paper_books", "create_paper_book", "paper_order"],
  gates: ["get_gates", "set_gates"],
  prop: ["list_rule_sets", "run_funded_lab"],
} as const satisfies Record<string, readonly ToolName[]>;

export type ToolGroup = keyof typeof TOOL_GROUPS;
const GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroup[];
export const isToolGroup = (x: unknown): x is ToolGroup => typeof x === "string" && Object.hasOwn(TOOL_GROUPS, x);

/** Room for tool definitions in one request. The newest group is always sent, even if it alone is larger. */
export const MAX_TOOL_TOKENS = 2_700;

/**
 * Lists only what is not already sent. Listing every group made Gemini Flash-Lite load tools it had in front of it.
 * The group is plain text and not a fixed choice, because Groq refuses the whole reply when a model names one that is not listed.
 */
const loadTools = (missing: ToolGroup[]) => ({
  type: "function" as const,
  function: {
    name: "load_tools",
    description: `Get tools that are not in this list. Never for a tool already here. Groups: ${missing.map((g) => `${g} (${TOOL_GROUPS[g].join(", ")})`).join("; ")}.`,
    parameters: { type: "object", properties: { group: { type: "string" } }, required: ["group"] } as Record<string, unknown>,
  },
});

function build(groups: ToolGroup[], checked: boolean) {
  const names: ToolName[] = [...BASE_TOOLS, ...groups.flatMap((g) => TOOL_GROUPS[g] as readonly ToolName[])];
  // Before a code check exists there is nothing run_python_strategy could run.
  return [...agentTools(checked ? names : names.filter((n) => n !== "run_python_strategy")), loadTools(GROUP_NAMES.filter((g) => !groups.includes(g)))];
}

export const groupOf = (tool: string) => GROUP_NAMES.find((g) => (TOOL_GROUPS[g] as readonly string[]).includes(tool));

/** Move a group to the newest place, so it is the last one dropped. */
export function useGroup(loaded: ToolGroup[], group: ToolGroup) {
  if (loaded.includes(group)) loaded.splice(loaded.indexOf(group), 1);
  loaded.push(group);
}

/** The tools to send: the newest loaded groups that fit, oldest dropped first. `loaded` is oldest first. */
export function offeredTools(loaded: ToolGroup[], checked: boolean) {
  let groups = loaded.slice(-GROUP_NAMES.length);
  let tools = build(groups, checked);
  while (groups.length > 1 && estimateTokens(JSON.stringify(tools)) > MAX_TOOL_TOKENS) {
    groups = groups.slice(1);
    tools = build(groups, checked);
  }
  return tools;
}

/** The starting groups: backtests, plus whatever the last answer used, so a follow up need not load it again. */
/** A question these words ask gets its tool at once: a small model says it cannot rather than load a group. */
const ASKED_FOR: [ToolGroup, RegExp][] = [
  ["compare", /\b(correlat\w*|co-?integrat\w*|beta|relationship between|leads?\b.{0,30}\blags?|lead[ -]lag|moves? (with|before|together))/i],
  ["study", /\b(daily range|average (daily )?(range|move)|gap (fill|stat)\w*|how often|hurst|mean[ -]revert\w*|random walk)/i],
];

export function startingGroups(lastAnswer: string, asked = ""): ToolGroup[] {
  const used = TOOL_NAMES.filter((n) => new RegExp(`^${n} `, "m").test(lastAnswer));
  const extra = GROUP_NAMES.filter((g) => g !== "backtest" && (TOOL_GROUPS[g] as readonly string[]).some((t) => used.includes(t as ToolName)));
  return ["backtest", ...extra, ...ASKED_FOR.filter(([, re]) => re.test(asked)).map(([group]) => group)];
}
