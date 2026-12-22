import type { AgentStep } from "./ai";

/**
 * What an earlier answer did, in one short note the agent gets back with the chat. Without it a follow up such as
 * "now with a 2% stop" reached a model that no longer knew which run it was about. Pure.
 */
export function withSteps(content: string, steps?: AgentStep[]): string {
  if (!steps?.length) return content;
  const lines = steps.map((s) => {
    const { code: _code, ...args } = (s.args && typeof s.args === "object" ? s.args : {}) as Record<string, unknown>;
    const text = JSON.stringify(args);
    return `${s.tool} ${text.length > 600 ? `${text.slice(0, 600)}...` : text}${s.ok ? "" : ` failed: ${(s.error ?? "").slice(0, 200)}`}${s.runId ? ` (run id ${s.runId})` : ""}`;
  });
  return `${content}\n\n[App note, not shown to the user. Tools used for this answer:\n${lines.join("\n").slice(0, 2500)}]`;
}
