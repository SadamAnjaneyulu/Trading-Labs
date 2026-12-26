/**
 * Skills: the kinds of work the desk agent does, each with only the few tools and the short guide it needs.
 * A free model picks the right tool far more often from four tools than from forty, and Groq's free plan cannot take
 * every tool in one request anyway. The router starts each question with the skills its words ask for; the model
 * can ask for another with use_skill. Pure.
 */
import { agentTools } from "../agentSchema";
import { estimateTokens } from "../agentTokens";
import { TOOL_NAMES, type ToolName } from "../research/specs";
import { COMPARES, DAY_SHAPE } from "../studyAsk";
import { SKILL_BODIES } from "./skillBodies";

/** Sent with every skill: the look up and the test card are needed in almost every question. */
export const BASE_TOOLS = ["list_market_data", "test_idea"] as const satisfies readonly ToolName[];

type Skill = {
  /** What the skill is for, in a few words, told to a model that asked for a skill that does not exist. */
  purpose: string;
  tools: readonly ToolName[];
  /** How to use these tools. Sent only while the skill is loaded. */
  guide?: string;
  /** Words that start a question with this skill already loaded. */
  asks?: RegExp;
};

export const SKILLS = {
  test: {
    purpose: "setting searches, time of day bias",
    tools: ["run_backtest", "time_of_day_profile", "list_instruments"],
    guide: "A range of values to search: run_backtest, then the user picks a version for run_checks. A range for coded rules: skill code. Bias, seasonality or \"returns every N minutes\": time_of_day_profile. Report average returns, hit rates and which slots pass.",
  },
  checks: {
    purpose: "out of sample checks",
    tools: ["validate_strategy", "run_checks"],
    guide: "To go past a failed step: run_checks with the run id and go_past. validate_strategy only when asked.",
    asks: /\b(validat\w*|walk[\s-]?forward|out[\s-]?of[\s-]?sample|oos|go past|next step|run (the )?checks?)\b/i,
  },
  lock: {
    purpose: "the held back days lock",
    tools: ["set_oos_lock"],
    guide: "Move the lock only when the user asked.",
    asks: /\block\b/i,
  },
  code: {
    purpose: "Python strategy code",
    tools: ["check_strategy_code", "run_python_strategy", "get_example_code"],
    asks: /\b(python|code|script|def\s+\w+\()/i,
  },
  code_files: {
    purpose: "stored code files",
    tools: ["save_strategy_code", "read_strategy_code", "edit_strategy_code"],
    asks: /\b(save|edit|open|read)\b.{0,20}\bcode\b/i,
  },
  study: {
    purpose: "market behaviour studies",
    tools: ["study_condition", "series_stats", "list_templates"],
    guide: "A study measures behaviour and has no entry or exit. After a setup: study_condition.",
    asks: DAY_SHAPE,
  },
  results: {
    purpose: "earlier runs and their trades",
    tools: ["list_research_runs", "get_research_run", "get_run_trades", "score_trades", "rerun_research_run"],
    asks: /\b(run id|last run|earlier run|my runs|trades? (of|from|in) (the|that|my)|rerun|re-run)\b/i,
  },
  strategies: {
    purpose: "saved strategies",
    tools: ["list_strategies", "get_strategy", "save_strategy"],
    asks: /\b(saved|my) strateg(y|ies)\b|\bsave (this|it|the strategy)\b|\bregistry\b/i,
  },
  compare: {
    purpose: "correlation, lead and lag",
    tools: ["compare_series"],
    asks: COMPARES,
  },
  ml: {
    purpose: "classic ML models",
    tools: ["train_ml_model"],
    guide: "Only classic models: linear, logistic, tree based, gradient boosted. Never a deep or transformer model.",
    asks: /\b(ml|machine learning|regression|xgboost|gradient boost\w*|random forest|train (a )?model)\b/i,
  },
  bulk: {
    purpose: "thousands of tests at once",
    tools: ["start_bulk_backtest", "get_bulk_backtest"],
    asks: /\b(bulk|thousands?|every combination|all combinations|mass test)\b/i,
  },
  options: {
    purpose: "ATM option buy tests",
    tools: ["test_option_idea", "get_option_idea"],
    guide: "ATM call or put buys on an index range break: test_option_idea.",
    asks: /\b(atm|calls?|puts?|options?|ce|pe|premium|strike)\b/i,
  },
  jobs: {
    purpose: "queued long runs",
    tools: ["estimate_run", "submit_job", "get_job", "cancel_job"],
    asks: /\b(job|queue|cancel)\b/i,
  },
  paper: {
    purpose: "paper trading",
    tools: ["list_paper_books", "create_paper_book", "paper_order"],
    guide: "Ask before any paper order.",
    asks: /\bpaper\b/i,
  },
  gates: {
    purpose: "the desk's gates",
    tools: ["get_gates", "set_gates"],
    guide: "Ask before a gate change.",
    asks: /\bgates?\b/i,
  },
  prop: {
    purpose: "prop firm rules",
    tools: ["list_rule_sets", "run_funded_lab"],
    asks: /\b(prop|funded|evaluation|challenge|topstep|apex|ftmo)\b/i,
  },
} as const satisfies Record<string, Skill>;

export type SkillId = keyof typeof SKILLS;
export const SKILL_IDS = Object.keys(SKILLS) as SkillId[];
export const isSkill = (x: unknown): x is SkillId => typeof x === "string" && Object.hasOwn(SKILLS, x);
export const skillOf = (tool: string) => SKILL_IDS.find((s) => (SKILLS[s].tools as readonly string[]).includes(tool));

/** Every research tool the agent can reach through some skill. */
export const AGENT_TOOLS: readonly ToolName[] = [...BASE_TOOLS, ...SKILL_IDS.flatMap((s) => SKILLS[s].tools)];

/** Room for tool definitions in one request. The newest skill is always sent, even if it alone is larger. */
export const MAX_TOOL_TOKENS = 2_700;

/**
 * Lists only the skills not already sent. The skill is plain text and not a fixed choice, because Groq refuses the
 * whole reply when a model names one that is not listed.
 */
const useSkill = (missing: SkillId[]) => ({
  type: "function" as const,
  function: {
    name: "use_skill",
    description: `Load tools not in this list. Never for one already here. Skills: ${missing.map((s) => `${s} (${SKILLS[s].tools.join(", ")})`).join("; ")}.`,
    parameters: { type: "object", properties: { skill: { type: "string" } }, required: ["skill"] } as Record<string, unknown>,
  },
});

function build(skills: SkillId[], checked: boolean) {
  const names: ToolName[] = [...BASE_TOOLS, ...skills.flatMap((s) => SKILLS[s].tools as readonly ToolName[])];
  // Before a code check exists there is nothing run_python_strategy could run.
  return [...agentTools(checked ? names : names.filter((n) => n !== "run_python_strategy")), useSkill(SKILL_IDS.filter((s) => !skills.includes(s)))];
}

/** Move a skill to the newest place, so it is the last one dropped. */
export function useLoaded(loaded: SkillId[], skill: SkillId) {
  if (loaded.includes(skill)) loaded.splice(loaded.indexOf(skill), 1);
  loaded.push(skill);
}

/** The skills that fit in one request: the newest loaded ones, oldest dropped first. `loaded` is oldest first. */
export function fittingSkills(loaded: SkillId[], checked: boolean): SkillId[] {
  let skills = loaded.slice(-SKILL_IDS.length);
  while (skills.length > 1 && estimateTokens(JSON.stringify(build(skills, checked))) > MAX_TOOL_TOKENS) skills = skills.slice(1);
  return skills;
}

/** The tools to send for the loaded skills. */
export const offeredTools = (loaded: SkillId[], checked: boolean) => build(fittingSkills(loaded, checked), checked);

/** A skill's instructions from its SKILL.md, sent when it is loaded. */
export const bodyOf = (skill: SkillId) => SKILL_BODIES[skill]?.body ?? "";

/** Most characters of skill instructions in one request, so the conversation keeps its room on Groq's free plan. */
export const MAX_SKILL_CHARS = 2_000;

/** The instructions of the skills sent, newest first, as many whole ones as fit. */
export function skillNotes(skills: SkillId[]): string {
  const out: string[] = [];
  let used = 0;
  for (const s of skills.slice().reverse()) {
    const body = bodyOf(s);
    if (!body || used + body.length > MAX_SKILL_CHARS) continue;
    out.unshift(`[${s} skill]\n${body}`);
    used += body.length;
  }
  return out.join("\n\n");
}

/** The guides of the skills that are sent, one line each. */
export const guidesFor = (skills: SkillId[]) =>
  skills.flatMap((s) => {
    const guide = (SKILLS[s] as Skill).guide;
    return guide ? [guide] : [];
  }).join(" ");

/**
 * Route: the skills a question starts with. Strategy tests always, whatever the last answer used so a follow up need
 * not ask again, and whatever the newest words plainly ask for, so a small model never has to say it cannot.
 */
export function startingSkills(lastAnswer: string, asked = ""): SkillId[] {
  const used = TOOL_NAMES.filter((n) => new RegExp(`^${n} `, "m").test(lastAnswer));
  const fromLast = SKILL_IDS.filter((s) => s !== "test" && (SKILLS[s].tools as readonly string[]).some((t) => used.includes(t as ToolName)));
  const fromWords = SKILL_IDS.filter((s) => {
    const re = (SKILLS[s] as Skill).asks;
    return re !== undefined && !fromLast.includes(s) && re.test(asked);
  });
  return ["test", ...fromLast, ...fromWords];
}

/** Loads the skill a model asked for and says what it can call now. */
export function loadSkill(loaded: SkillId[], args: unknown): string {
  const a = args as { skill?: unknown; group?: unknown } | null;
  const skill = a?.skill ?? a?.group;
  if (!isSkill(skill)) return `Error: there is no such skill. Skills: ${SKILL_IDS.map((s) => `${s} (${SKILLS[s].purpose})`).join("; ")}.`;
  useLoaded(loaded, skill);
  const body = bodyOf(skill);
  return `Loaded: ${SKILLS[skill].tools.join(", ")}. Call them now.${body ? `\n${body}` : ""}`;
}
