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
export const SERVER_INFO = { name: "trading-labs", title: "Trading Labs", version: "1.0.0" };

export const INSTRUCTIONS = `Trading Labs is a quant research desk. These tools run backtests, validation, time of day studies and AI written strategy code on the user's own market data lake, and record every run in a research ledger.
Start with test_idea for any trading idea: it finds the data, splits it, fills in costs and runs every test in order. For step by step work, start with list_market_data and list_instruments. Use run_backtest for discovery (in sample dates only), run_checks to take one version of a backtest through the gated tests in order (it stops at the first fail), validate_strategy for in and out of sample with walk forward, PBO, deflated Sharpe, cost stress, Monte Carlo and regimes, time_of_day_profile for bias by time slot or weekday, honesty_checks on a frozen candidate before its held back days (fill stress, era split against a random rule, month by month stability, expiry eras), expiry_audit before any NIFTY or SENSEX expiry day study, study_condition for what follows any condition, and run_python_strategy when no template fits.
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
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: toolList() });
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
