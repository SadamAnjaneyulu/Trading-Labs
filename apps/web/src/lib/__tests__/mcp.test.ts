import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

vi.mock("server-only", () => ({}));
const calls: { name: string; args: unknown; userId: string }[] = [];
vi.mock("@/lib/apiKeys", () => ({
  authenticate: async (req: Request) =>
    req.headers.get("authorization") === "Bearer tl_good_key_for_tests_000000"
      ? { ok: true, userId: "u1" }
      : { ok: false, status: 401, error: "Send your Trading Labs API key" },
}));
vi.mock("@/lib/research/tools", () => ({
  runTool: async (ctx: { userId: string }, name: string, args: unknown) => {
    calls.push({ name, args, userId: ctx.userId });
    if (name === "validate_strategy") throw new Error("Invalid validate_strategy request: is_end: Required");
    return { summary: `ran ${name}`, data: {} };
  },
}));
vi.mock("@/lib/research/errors", () => ({ toolError: (e: Error) => ({ status: 422, message: e.message }) }));

import { POST, GET } from "@/app/api/mcp/route";

/** Route the official MCP client's HTTP calls straight into the Next route handler. */
const viaRoute = (async (url: string | URL | Request, init?: RequestInit) => {
  const req = new Request(url, init);
  if (req.method === "POST") return POST(req);
  return GET();
}) as typeof fetch;

async function connect(key: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("https://lab.test/api/mcp"), {
    fetch: viaRoute,
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  });
  await client.connect(transport);
  return client;
}

describe("MCP server", () => {
  it("works with the official MCP client: handshake, tool list, tool call", async () => {
    const client = await connect("tl_good_key_for_tests_000000");
    expect(client.getServerVersion()?.name).toBe("trading-labs");
    expect(client.getInstructions()).toContain("never guess anything that changes a result");
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_market_data", "run_backtest", "validate_strategy", "time_of_day_profile", "run_python_strategy", "score_trades", "get_research_run"]));
    const v = tools.find((t) => t.name === "validate_strategy")!;
    expect(v.inputSchema.required).toContain("is_end");
    const r = await client.callTool({ name: "list_market_data", arguments: {} });
    expect(r.isError).toBe(false);
    expect((r.content as { text: string }[])[0].text).toBe("ran list_market_data");
    expect(calls.at(-1)).toMatchObject({ name: "list_market_data", userId: "u1" });
    await client.ping();
    await client.close();
  });

  it("offers ready made prompts and fills them from the given words only", async () => {
    const client = await connect("tl_good_key_for_tests_000000");
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toContain("test_trading_idea");
    const got = await client.getPrompt({ name: "test_trading_idea", arguments: { idea: "buy the first 5 minute break", instrument: "NIFTY" } });
    expect((got.messages[0].content as { text: string }).text).toContain("buy the first 5 minute break");
    await expect(client.getPrompt({ name: "test_trading_idea", arguments: { idea: "x" } })).rejects.toThrow(/instrument/);
    await client.close();
  });

  it("refuses a protocol version it does not speak", async () => {
    const res = await POST(new Request("https://lab.test/api/mcp", { method: "POST", headers: { authorization: "Bearer tl_good_key_for_tests_000000", "mcp-protocol-version": "1999-01-01" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));
    expect(res.status).toBe(400);
  });

  it("returns a failed tool run as a readable error result", async () => {
    const client = await connect("tl_good_key_for_tests_000000");
    const r = await client.callTool({ name: "validate_strategy", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain("is_end");
    await expect(client.callTool({ name: "no_such_tool", arguments: {} })).rejects.toThrow();
    await client.close();
  });

  it("refuses requests without a valid key", async () => {
    const res = await POST(new Request("https://lab.test/api/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("answers a notification with 202 and offers no event stream", async () => {
    const res = await POST(new Request("https://lab.test/api/mcp", { method: "POST", headers: { authorization: "Bearer tl_good_key_for_tests_000000" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }));
    expect(res.status).toBe(202);
    expect((await GET()).status).toBe(405);
  });
});
