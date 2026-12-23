import { it } from "vitest";
import { offeredTools, TOOL_GROUPS, type ToolGroup } from "../agentGroups";
import { AI_SETTINGS, SYSTEM_PROMPT } from "../ai";
import { estimateTokens } from "../agentTokens";

it("prints request sizes (temporary)", () => {
  for (const g of Object.keys(TOOL_GROUPS) as ToolGroup[]) {
    const t = offeredTools(["backtest", g], true);
    const tools = estimateTokens(JSON.stringify(t));
    console.log(`SIZE ${g} names=${t.map((x) => x.function.name).length} tools=${tools} margin=${AI_SETTINGS.requestTokens - estimateTokens(SYSTEM_PROMPT) - tools - AI_SETTINGS.maxOutputTokens}`);
  }
});
