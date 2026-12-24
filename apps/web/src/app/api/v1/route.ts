import "server-only";
import { authenticate } from "@/lib/apiKeys";
import { INSTRUCTIONS, SERVER_INFO } from "@/lib/mcp";
import { apiError, apiOk } from "@/lib/apiReply";
import { TOOL_NAMES, TOOL_SPECS, toolJsonSchema } from "@/lib/research/specs";

/** Index of the REST API: every tool with its input schema. The same tools are served over MCP at /api/mcp. */
export async function GET(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status, a.error);
  return apiOk({
    name: "Trading Labs research API",
    version: "v1",
    build: SERVER_INFO.version,
    key: a.keyName,
    openapi: "/api/v1/openapi.json",
    rules: INSTRUCTIONS,
    call: "POST /api/v1/tools/{name} with the tool's arguments as the JSON body",
    mcp: "/api/mcp",
    tools: TOOL_NAMES.map((name) => ({
      name, title: TOOL_SPECS[name].title, description: TOOL_SPECS[name].description, read_only: TOOL_SPECS[name].readOnly,
      path: `/api/v1/tools/${name}`, input_schema: toolJsonSchema(name),
    })),
  });
}
