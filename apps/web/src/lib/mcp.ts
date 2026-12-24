/**
 * Model Context Protocol server, Streamable HTTP transport in stateless mode: every POST carries one
 * JSON-RPC message and gets one JSON answer, so it runs on serverless functions with no session store.
 * No server sent event stream is offered (GET answers 405), which the transport allows.
 *
 * Pure: the tool runner and the error mapping are injected, so this file is unit tested with the
 * official MCP client.
 */
import { RESEARCH_RULES, TOOL_NAMES, TOOL_SPECS, isToolName, toolJsonSchema } from "@/lib/research/specs";

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_INFO = {
  name: "trading-labs", title: "Trading Labs", version: "1.1.0",
  description: "Backtests, validation and studies on your own market data, each recorded in a research ledger.",
};

/** Ready made starting points an MCP client can offer as commands. They give the AI no rule values to guess. */
export const PROMPTS = [
  {
    name: "test_trading_idea", title: "Test a trading idea",
    description: "Run one idea through the whole test sequence, stopping at the first fail.",
    arguments: [
      { name: "idea", description: "The entry and exit rules in your own words", required: true },
      { name: "instrument", description: "What to test it on, for example NIFTY or MNQ", required: true },
    ],
    text: (a: Record<string, string>) => `Test this trading idea on ${a.instrument} with test_idea: ${a.idea}\nIf a rule is missing or unclear, ask me before running. Say which values the test filled in, then report each gate, what could be luck, and what failed.`,
  },
  {
    name: "time_of_day_study", title: "Time of day study",
    description: "Average move by time slot, with false discovery control and an out of sample sign check.",
    arguments: [{ name: "instrument", description: "For example NIFTY or MNQ", required: true }],
    text: (a: Record<string, string>) => `Run a time of day study on ${a.instrument} with time_of_day_profile. Ask me for the bar size, the in sample end date and the false discovery rate if I have not given them. Report only what survives the correction, and say what is not supported.`,
  },
  {
    name: "audit_research_run", title: "Audit a research run",
    description: "Attack one ledger entry: overfitting, costs, concentration and reproducibility.",
    arguments: [{ name: "run_id", description: "The id shown in the research ledger", required: true }],
    text: (a: Record<string, string>) => `Audit research run ${a.run_id}. Read it with get_research_run, check reproducibility with rerun_research_run, and argue why the result might be fake: number of tries, parameter neighbours, cost sensitivity, trade concentration. Change nothing.`,
  },
];

export const INSTRUCTIONS = `Trading Labs is a quant research desk. These tools run backtests, validation, time of day studies and AI written strategy code on the user's own market data lake, and record every run in a research ledger.
Start with test_idea for any trading idea: it finds the data, splits it, fills in costs and runs every test in order. For step by step work, start with list_market_data and list_instruments. Use run_backtest for discovery (in sample dates only), run_checks to take one version of a backtest through the gated tests in order (it stops at the first fail), validate_strategy for in and out of sample with walk forward, PBO, deflated Sharpe, cost stress, Monte Carlo and regimes, time_of_day_profile for bias by time slot or weekday, study_condition for what follows any condition, and run_python_strategy when no template fits.
Long result tables are paged: get_research_run with the run id and an offset returns the next rows.

${RESEARCH_RULES}`;

type Json = Record<string, unknown>;
type Req = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
export type McpCall = (name: string, args: unknown) => Promise<{ summary: string }>;
export type McpDeps = { call: McpCall; errorOf: (e: unknown) => { message: string } };

const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const ok = (id: unknown, result: Json) => ({ jsonrpc: "2.0", id, result });

export function toolList() {
  return TOOL_NAMES.map((name) => {
    const s = TOOL_SPECS[name];
    return {
      name,
      title: s.title,
      description: s.description,
      inputSchema: toolJsonSchema(name),
      annotations: { title: s.title, readOnlyHint: s.readOnly, destructiveHint: false, idempotentHint: s.readOnly, openWorldHint: false },
    };
  });
}

async function one(msg: Req, deps: McpDeps): Promise<Json | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(msg?.id, -32600, "Invalid request");
  const isNotification = msg.id === undefined || msg.id === null;
  const params = (msg.params ?? {}) as Json;
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...: nothing to answer
  switch (msg.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok(msg.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: toolList() });
    case "prompts/list":
      return ok(msg.id, { prompts: PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })) });
    case "prompts/get": {
      const prompt = PROMPTS.find((p) => p.name === params.name);
      if (!prompt) return err(msg.id, -32602, `Unknown prompt: ${String(params.name)}`);
      const given = (params.arguments ?? {}) as Record<string, unknown>;
      const missing = prompt.arguments.filter((a) => a.required && (typeof given[a.name] !== "string" || !given[a.name])).map((a) => a.name);
      if (missing.length) return err(msg.id, -32602, `Missing argument: ${missing.join(", ")}`);
      return ok(msg.id, { description: prompt.description, messages: [{ role: "user", content: { type: "text", text: prompt.text(given as Record<string, string>) } }] });
    }
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string" || !isToolName(name)) return err(msg.id, -32602, `Unknown tool: ${String(name)}`);
      try {
        const r = await deps.call(name, params.arguments ?? {});
        return ok(msg.id, { content: [{ type: "text", text: r.summary }], isError: false });
      } catch (e) {
        // A tool that ran and failed is a result the model can read and fix, not a protocol error.
        return ok(msg.id, { content: [{ type: "text", text: deps.errorOf(e).message }], isError: true });
      }
    }
    default:
      return err(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Answer one POST body. Returns null when the body held only notifications (HTTP 202, no body). */
export async function handleMcp(body: unknown, deps: McpDeps): Promise<unknown> {
  if (Array.isArray(body)) {
    if (!body.length) return err(null, -32600, "Empty batch");
    const out = (await Promise.all(body.map((m) => one(m as Req, deps)))).filter(Boolean);
    return out.length ? out : null;
  }
  if (!body || typeof body !== "object") return err(null, -32700, "Parse error");
  return one(body as Req, deps);
}
