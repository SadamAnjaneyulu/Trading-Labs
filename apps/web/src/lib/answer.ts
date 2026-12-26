/**
 * Result numbers reach the user only from code. A free model once wrote whole result tables that no run produced,
 * so after a test its words are dropped and the desk writes the answer, and words that quote numbers nothing
 * produced are removed. Pure.
 */
import type { AgentStep } from "./agent/types";
import { carriesResult } from "./blind";
import { checksVerdict, whyFailed } from "./checks";
import { evidence } from "./evidence";
import { plainError } from "./plainError";

/** How an answer written here starts. The page reads it to label the answer. */
export const FROM_RUNS = "**From the test results.**";
export const NO_RUN = "**No test ran for this.** The model wrote result numbers that no run produced, so they were removed. Nothing here has been tested. Send your request again, or ask me to run it.";
export const UNCHECKED = "The written summary had numbers that the tool did not produce, so it was removed. The tables below come from the tool itself.";

/** Tools that test a rule. When one is refused, the desk says why: a model once made up reasons for a refusal. */
const RULE_TESTS = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model", "run_checks"]);

/** Why nothing ran, when the last thing tried was a test and it was refused. */
export function refused(steps: AgentStep[]): string | null {
  const last = steps.findLast((s) => s.tool !== "use_skill" && s.tool !== "load_tools" && s.tool !== "list_market_data" && s.tool !== "list_instruments");
  if (!last || last.ok || last.closed || !RULE_TESTS.has(last.tool) || steps.some((s) => s.ok && RULE_TESTS.has(s.tool))) return null;
  return `**Nothing ran.** ${last.say ?? plainError(last.error ?? "")}`;
}

/** Tools whose answer the desk writes itself. */
const WRITTEN = new Set(["test_idea", "run_checks", "run_backtest", "validate_strategy"]);

type Metrics = { total_trades?: number; win_rate?: number | null; profit_factor?: number | null; profit_factor_infinite?: boolean; sharpe?: number | null; return_pct?: number | null; max_drawdown_pct?: number | null; trades_per_day?: number | null };

const n = (v: number | null | undefined, unit = "") => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 100) / 100}${unit}` : "n/a");
const cells = (m: Metrics = {}) => [n(m.total_trades), n(m.win_rate, "%"), m.profit_factor_infinite ? "inf" : n(m.profit_factor), n(m.sharpe), n(m.return_pct, "%"), n(m.max_drawdown_pct, "%"), n(m.trades_per_day)];
const HEADS = ["Trades", "Win rate", "Profit factor", "Sharpe", "Return", "Max drawdown", "Trades a day"];
const table = (first: string[], rows: string[][]) => {
  const head = [...first, ...HEADS];
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
};
const settings = (p: Record<string, unknown> = {}, keys = Object.keys(p)) => keys.map((k) => `${k.replaceAll("_", " ")} ${String(p[k])}`).join(", ");
const costs = (e: Record<string, unknown> = {}) =>
  `Costs: ${n(e.cost_per_contract as number)} a round trip, fee ${n(e.fee_pct as number, "%")}, slippage ${n(e.slippage_points as number)} points, point value ${n(e.point_value as number)}.`;

type Result = {
  steps?: unknown; rows?: { params: Record<string, unknown>; metrics?: Metrics; in_sample?: Metrics; out_of_sample?: Metrics; dsr?: number | null }[];
  params?: Record<string, unknown>; execution?: Record<string, unknown>; idea?: { instrument: string; bars: string; tries: number; warnings?: string[] };
  warnings?: string[];
  in_sample?: { first: string; last: string }; report?: { metrics: Metrics; dsr: number | null; n_trials: number };
  first_session?: string; last_session?: string; combinations?: number;
};

/** A finished result, or the start of a run that reports on the page. */
function hasResult(result: unknown) {
  const r = (result ?? {}) as Result & { kind?: unknown };
  return (Array.isArray(r.steps) && Boolean(r.report && r.in_sample)) || Boolean(r.rows?.length) || r.kind === "universe";
}

const warned = (r: Result) => [...(r.idea?.warnings ?? []), ...(r.warnings ?? [])].map((w) => `Warning: ${w}`);

function written(s: AgentStep): string {
  const r = (s.result ?? {}) as Result;
  const args = (s.args ?? {}) as { symbol?: string; timeframe?: string; template?: string };
  const name = r.idea ? `${r.idea.instrument}, ${r.idea.bars}` : `${args.symbol ?? "Test"} ${args.timeframe ?? ""}`.trim();
  const run = s.runId ? ` Run ${s.runId}.` : "";
  if (Array.isArray(r.steps) && r.report && r.in_sample) {
    return [
      `## ${name}`,
      `${checksVerdict(r as Parameters<typeof checksVerdict>[0]).text}${run}`,
      ...whyFailed(r as Parameters<typeof whyFailed>[0]),
      `Rule run: ${args.template?.replaceAll("_", " ") ?? "own rule"}, ${settings(r.params)}.`,
      `Built-on days ${r.in_sample.first} to ${r.in_sample.last}:`,
      table([], [cells(r.report.metrics)]),
      `Deflated Sharpe ${n(r.report.dsr)}, counting ${n(r.report.n_trials)} tries.`,
      costs(r.execution),
      ...warned(r),
    ].join("\n\n");
  }
  if (r.rows?.length) {
    const keys = Object.keys(r.rows[0].params).filter((k) => new Set(r.rows!.map((x) => String(x.params[k]))).size > 1);
    const varied = keys.length ? keys : Object.keys(r.rows[0].params);
    const split = Boolean(r.rows[0].out_of_sample);
    const body = r.rows.flatMap((x) => split
      ? [[...varied.map((k) => String(x.params[k])), "Built on", ...cells(x.in_sample)], [...varied.map((k) => String(x.params[k])), "Held back", ...cells(x.out_of_sample)]]
      : [[...varied.map((k) => String(x.params[k])), ...cells(x.metrics)]]);
    const best = !split && r.rows.length > 1
      ? [...r.rows].filter((x) => typeof x.metrics?.sharpe === "number").sort((a, b) => b.metrics!.sharpe! - a.metrics!.sharpe!)[0]
      : undefined;
    return [
      `## ${name}`,
      `${r.rows.length} version${r.rows.length === 1 ? "" : "s"}${r.first_session ? `, ${r.first_session} to ${r.last_session}` : ""}.${run} Every version counts as a try.`,
      table([...varied.map((k) => k.replaceAll("_", " ")), ...(split ? ["Days"] : [])], body),
      ...(best ? [`Highest Sharpe here: ${settings(best.params, varied)} (${n(best.metrics!.sharpe)}). It was picked from ${r.rows.length} versions, so it is not proof of anything.`] : []),
      costs(r.execution),
      ...warned(r),
    ].join("\n\n");
  }
  return `## ${name}\n\nStarted. There is no result yet; its progress is below.`;
}

/** The answer for the tests that ran in this turn, or null when none did. */
export function codeAnswer(steps: AgentStep[]): string | null {
  const ran = steps.filter((s) => s.ok && WRITTEN.has(s.tool) && hasResult(s.result));
  if (!ran.length) return null;
  const failed = steps.filter((s) => !s.ok && WRITTEN.has(s.tool) && !ran.some((r) => (r.args as { symbol?: string })?.symbol === (s.args as { symbol?: string })?.symbol));
  return [
    FROM_RUNS,
    ...ran.map(written),
    ...failed.map((s) => `## ${(s.args as { symbol?: string })?.symbol ?? "Test"}\n\nDid not run. ${s.say ?? plainError(s.error ?? "")}`),
    "A backtest is not proof of an edge.",
  ].join("\n\n");
}

const METRIC = /\b(sharpe|sortino|profit factor|win[\s-]?rate|draw[\s-]?down|total trades|trades (per|a) day|cagr)\b|\breturns?\b(?=[^\n.]{0,25}\d[\d.,]*\s*%)/i;
const CLAIM = new RegExp(`(?:${METRIC.source})[^\\n.]{0,30}?\\d`, "i");
/** A results table: a header naming a measure, then rows with digits. */
const hasTable = (text: string) => /\|[^\n]*\b(sharpe|win|trades|return|profit|pf|dd|drawdown)\b[^\n]*\|[\s\S]*\|[^\n]*\d[^\n]*\|/i.test(text);
/** Whether the words state a result. */
export const claimsResult = (text: string) => hasTable(text) || CLAIM.test(text);
/** Enough to stop showing a reply while it is still being written. */
export const looksLikeResult = (text: string) => METRIC.test(text) || /\|\s*-{2,}/.test(text);

const numbers = (text: string) => [...text.replace(/(\d)[,\u00a0\u202f ](?=\d{3}\b)/g, "$1").matchAll(/(?<![\w.])\d+(?:\.\d+)?%?/g)].map((m) => m[0]);

/** Numbers in `text` that are not, to the precision written, among those in `sources`. Small whole numbers and years are let through. */
function unmatched(text: string, sources: string[]): string[] {
  const known = sources.flatMap((s) => numbers(s).map((x) => Number.parseFloat(x)));
  return numbers(text).filter((raw) => {
    const value = Number.parseFloat(raw), places = raw.replace("%", "").split(".")[1]?.length ?? 0;
    if (!places && !raw.endsWith("%") && (value < 100 || (value >= 1900 && value <= 2100))) return false;
    const same = (x: number) => Math.abs(x - value) <= 0.5 * 10 ** -places + 1e-9;
    return !known.some((k) => same(k) || (raw.endsWith("%") && same(k * 100)));
  });
}

const NO_OPINION = "The agent is never given result numbers, so it does not judge them or suggest changes.";

/** The whole answer once a tool has returned a result, or null when none has. The model's own words are dropped. */
export function deskAnswer(steps: AgentStep[]): string | null {
  const seen = steps.filter((s) => s.ok && carriesResult(s.tool, s.result, s.runId));
  if (!seen.length) return null;
  const tests = codeAnswer(steps);
  const own = seen.flatMap((s) => (s.read ? [`\`\`\`text\n${s.read}\n\`\`\``] : []));
  if (tests) return [tests, ...own, NO_OPINION].join("\n\n");
  return [FROM_RUNS, ...(own.length ? own : ["The tables are below, straight from the tool."]), NO_OPINION].join("\n\n");
}

/**
 * The words that may be shown for a turn. `outputs` is what the tools sent back to the model in it, `said` what the
 * user wrote.
 */
export function guard(text: string, steps: AgentStep[], outputs: string[], said: string[]): string {
  const code = deskAnswer(steps);
  if (code) return code;
  const no = refused(steps);
  if (no) return no;
  const looked = evidence(steps).kind === "tested" || steps.some((s) => s.ok && /research_run|run_trades|get_job|strateg|bulk/.test(s.tool));
  const bad = unmatched(text, [...outputs, ...said]);
  if (looked) return bad.length ? UNCHECKED : text;
  if (claimsResult(text) && bad.length) return NO_RUN;
  // A market number the model wrote from memory (a percentage, a decimal or a price level) is marked as such, unless
  // the answer cites a page for it. A question back to the user offers choices, not facts.
  const facts = bad.filter((n) => n.endsWith("%") || n.includes(".") || Number.parseFloat(n) >= 1000);
  if (facts.length && !text.includes("?") && !/https?:\/\//.test(text)) return `${notChecked(facts)}\n\n${text}`;
  return text;
}

/** Shown above an answer whose numbers came from the model's memory, not from a tool, the user or a cited page. */
export const notChecked = (nums: string[]) =>
  `**Not checked:** ${[...new Set(nums)].slice(0, 5).join(", ")} ${nums.length === 1 ? "comes" : "come"} from the model's general knowledge, not from the desk's data or a cited page.`;
