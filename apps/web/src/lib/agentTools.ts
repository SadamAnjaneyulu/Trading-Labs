import "server-only";
import type { ToolOutput, ToolRunner } from "@/lib/agent/types";
import { withGaps, type CardReviewer } from "@/lib/agent/review";
import { db } from "@/lib/db";
import { ClosedRunError, runTool, type ToolContext } from "@/lib/research/tools";
import { isCard } from "@/lib/card";
import { BLIND_NOTE, carriesResult } from "@/lib/blind";
import { openCards, ranCards } from "@/lib/runCard";
import { namedIndices } from "@/lib/research/setups";
import { mayOpen, named, readsRuns, type ChatAccess } from "@/lib/runAccess";

/** Tools that test a rule: queued or not, they are drafted as a card first. */
const DRAFTED = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model"]);

/**
 * The in app agent uses the same research tools as the API and MCP server, but only the results its own chat may see.
 * With `review`, every card drafted is read again against the user's words before it is shown.
 */
export function makeToolRunner(userId: string, access: ChatAccess, chatId?: string, review?: CardReviewer): ToolRunner {
  const run = toolRunner(userId, access, chatId);
  return review ? async (name, args) => reviewed(await run(name, args), review) : run;
}

/** Each card in a tool's output, with what the review found missing from it. A review never fails the tool. */
async function reviewed(out: ToolOutput, review: CardReviewer): Promise<ToolOutput> {
  const one = async (o: ToolOutput): Promise<ToolOutput> => (isCard(o.forUser) ? { ...o, forUser: withGaps(o.forUser, (await review(o.forUser).catch(() => null)) ?? []) } : o);
  const [first, ...more] = await Promise.all([out, ...(out.more ?? [])].map(one));
  return out.more ? { ...first, more } : first;
}

function toolRunner(userId: string, access: ChatAccess, chatId?: string): ToolRunner {
  return async (name, args): Promise<ToolOutput> => {
    for (const id of readsRuns(name, args)) {
      if (mayOpen(access, id)) continue;
      const run = await db.searchRun.findFirst({ where: { id, userId }, select: { label: true } });
      const job = run ? null : await db.job.findFirst({ where: { id, userId }, select: { tool: true } });
      // An id that does not exist is left to the tool, which says so.
      if (run || job) throw new ClosedRunError({ id, label: run?.label || job?.tool || "a run" });
    }
    // A queued idea test would run without the card, so it is drafted like any other.
    const queued = args as { tool?: unknown; args?: unknown } | null;
    if (name === "submit_job" && DRAFTED.has(String(queued?.tool))) [name, args] = [String(queued?.tool), queued?.args];
    const ctx = { userId, via: "agent" as const, words: access.asked, pasted: access.pasted, latest: access.latest, draft: true };
    // One version of a built in rule is one idea, however the model asked: the same card, checks and report.
    const one = name === "run_backtest" || name === "validate_strategy" ? oneIdea(args, access.asked) : null;
    if (one) [name, args] = ["test_idea", one];
    if (name === "test_idea") {
      const open = chatId ? await openCards(userId, chatId) : [];
      return ideaCards({ ...ctx, priors: open.length || !chatId ? open : await ranCards(userId, chatId) }, args);
    }
    const r = await runTool(ctx, name, args);
    if (r.runId) access.ids.add(r.runId);
    if (name === "submit_job") access.ids.add((r.data as { id: string }).id);
    if (name === "get_strategy") return withoutResults(r, access);
    return blind(name, r);
  };
}

/** The page renders these from the data itself; the rest are shown as the tool's own words. */
const NOT_DRAWN = new Set(["get_research_run", "rerun_research_run", "get_job", "get_bulk_backtest", "get_option_idea"]);

/** What the model gets back: never a result. The user still gets all of it. */
function blind(name: string, r: { summary: string; data: unknown; runId?: string }): ToolOutput {
  // A note that a test is already running holds no result, and the desk reads it.
  if (!carriesResult(name, r.data, r.runId) || r.summary.startsWith("This test is already running")) return { forModel: r.summary, forUser: r.data, runId: r.runId };
  return { forModel: `${BLIND_NOTE}${r.runId ? ` Run id ${r.runId}.` : ""}`, forUser: r.data, runId: r.runId, ...(NOT_DRAWN.has(name) ? { read: r.summary } : {}) };
}

/** The idea in a backtest call that has one value for each setting, or null for a search over several. */
function oneIdea(args: unknown, words: string): Record<string, unknown> | null {
  const a = (args ?? {}) as Record<string, unknown> & { params?: Record<string, unknown> };
  if (typeof a.template !== "string") return null;
  const params = Object.entries(a.params ?? {}).map(([k, v]) => [k, Array.isArray(v) && v.length === 1 ? v[0] : v] as const);
  if (params.some(([, v]) => Array.isArray(v))) return null;
  return {
    market: a.market, symbol: a.symbol, template: a.template, params: Object.fromEntries(params),
    timeframe: typeof a.resample_minutes === "number" ? `${a.resample_minutes}m` : a.timeframe,
    ...(typeof a.hours === "string" && /new york|chicago|\d:\d\d|cash|rth/i.test(words) ? { hours: a.hours } : {}),
    ...(a.execution ? { execution: a.execution } : {}),
    ...(typeof a.is_end === "string" ? { is_end: a.is_end } : {}),
  };
}

/** One card for each index the user named, or for each card their change is about. A model often drafts only the first. */
async function ideaCards(ctx: ToolContext, args: unknown): Promise<ToolOutput> {
  const draft = async (sent: unknown): Promise<ToolOutput> => {
    return blind("test_idea", await runTool(ctx, "test_idea", sent));
  };
  const first = await draft(args);
  if (!isCard(first.forUser) || !first.forUser.args.symbol) return first;
  const { args: used } = first.forUser;
  const latest = namedIndices(ctx.latest ?? "");
  const named = latest.length ? latest : ctx.priors?.length ? ctx.priors.map((c) => ({ market: String(c.args.market), symbol: String(c.args.symbol) })) : namedIndices(`${ctx.pasted ?? ""}\n${ctx.words ?? ""}`);
  if (!named.some((n) => n.symbol === used.symbol)) return first;
  const cards = [];
  for (const n of named) {
    // A point value belongs to one instrument.
    cards.push(n.symbol === used.symbol ? first : await draft({ ...(args as object | null), ...used, ...n, execution: { ...(args as { execution?: object } | null)?.execution, point_value: undefined } }));
  }
  return { ...cards[0], more: cards.slice(1) };
}

/** A saved strategy holds the results of the runs attached to it. They stay closed unless the user named it here. */
function withoutResults(r: { data: unknown }, access: ChatAccess): ToolOutput {
  const { backtest, forward, validation, ledger, ...rules } = r.data as Record<string, unknown>;
  const s = rules as { id: string; name: string };
  if (mayOpen(access, s.id) || named(access, s.name)) return { forModel: `${JSON.stringify(rules)}\nIts saved results are never given to you. The user reads them on the Strategies page.`, forUser: r.data };
  return { forModel: `${JSON.stringify(rules)}\nIts saved results are left out: the user has not named this strategy in this chat.`, forUser: rules };
}
