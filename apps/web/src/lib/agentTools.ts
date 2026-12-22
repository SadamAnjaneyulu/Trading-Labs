import "server-only";
import type { ToolOutput, ToolRunner } from "@/lib/ai";
import { runTool, type ToolContext } from "@/lib/research/tools";

/** The in app agent uses the same research tools as the API and MCP server; see lib/research. */
export function makeToolRunner(userId: string, via: ToolContext["via"] = "agent"): ToolRunner {
  return async (name, args): Promise<ToolOutput> => {
    const r = await runTool({ userId, via }, name, args);
    return { forModel: r.summary, forUser: r.data, runId: r.runId };
  };
}
