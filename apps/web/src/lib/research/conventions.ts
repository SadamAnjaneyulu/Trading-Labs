/**
 * The conventions file for an outside AI (Claude Code, Codex, Gemini): save it as CLAUDE.md or
 * AGENTS.md in the folder the AI works in, so it follows the desk's rules before its first call.
 * Built from the same text the MCP server sends, so the two never drift apart. Pure.
 */
import { INSTRUCTIONS } from "@/lib/mcp";
import { EXAMPLES } from "./examples";

export const ORIGIN = "{{origin}}";

export function conventionsFile(origin: string = ORIGIN): string {
  return `# Trading Labs research conventions

This folder's AI works with the Trading Labs research desk. Follow these rules for every research task.

## Connect

- MCP server: ${origin}/api/mcp (Streamable HTTP), header \`Authorization: Bearer <key>\`
- REST: ${origin}/api/v1, same header
- Keep the key in an environment variable, never in this file, a chat or a repository.

## How the desk works

${INSTRUCTIONS}

## Writing strategy code

- Call check_strategy_code before run_python_strategy, on the exact code. Any change needs a new check.
- Save code you will reuse with save_strategy_code, then pass code_name; change it with edit_strategy_code so every version stays in the ledger.
- Declare PARAMS = {...} as a literal dict and read ex["params"] to run a grid.
- Start from an example (get_example_code): ${EXAMPLES.map((e) => e.name).join(", ")}.
- Call estimate_run before a large grid, and submit_job when it is close to the time limit.

## Reporting

- Report the seven desk metrics for every combination: total trades, win rate, profit factor, Sharpe, return, max drawdown, trades per day.
- Say which execution settings were used and where they came from. Slippage is an assumption unless the user set it.
- Quote the research ledger id of every run you cite, and say when a result is an out of sample look.
`;
}
