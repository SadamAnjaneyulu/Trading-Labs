import "server-only";
import type { ToolOutput, ToolRunner } from "@/lib/ai";
import { db } from "@/lib/db";
import { ClosedRunError, runTool } from "@/lib/research/tools";
import { mayOpen, named, readsRuns, type ChatAccess } from "@/lib/runAccess";

/** Tools that test a rule: queued or not, they are drafted as a card first. */
const DRAFTED = new Set(["test_idea", "run_backtest", "validate_strategy", "run_python_strategy", "train_ml_model"]);

/** The in app agent uses the same research tools as the API and MCP server, but only the results its own chat may see. */
export function makeToolRunner(userId: string, access: ChatAccess): ToolRunner {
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
    const r = await runTool({ userId, via: "agent", words: access.asked, draft: true }, name, args);
    if (r.runId) access.ids.add(r.runId);
    if (name === "submit_job") access.ids.add((r.data as { id: string }).id);
    if (name === "get_strategy") return withoutResults(r, access);
    return { forModel: r.summary, forUser: r.data, runId: r.runId };
  };
}

/** A saved strategy holds the results of the runs attached to it. They stay closed unless the user named it here. */
function withoutResults(r: { data: unknown }, access: ChatAccess): ToolOutput {
  const { backtest, forward, validation, ledger, ...rules } = r.data as Record<string, unknown>;
  const s = rules as { id: string; name: string };
  if (mayOpen(access, s.id) || named(access, s.name)) return { forModel: JSON.stringify(r.data), forUser: r.data };
  return { forModel: `${JSON.stringify(rules)}\nIts saved results are left out: the user has not named this strategy in this chat.`, forUser: rules };
}
