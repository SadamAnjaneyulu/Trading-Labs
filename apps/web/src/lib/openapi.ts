import { TOOL_NAMES, TOOL_SPECS, toolJsonSchema } from "@/lib/research/specs";
import { SERVER_INFO } from "@/lib/mcp";

const json = (schema: object) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** The REST API as an OpenAPI 3.1 document, built from the same tool specs the server runs. */
export function openApi(origin: string) {
  const failures = Object.fromEntries(
    [["400", "The body is not JSON"], ["401", "No key, or a revoked one"], ["403", "The key's owner is not a desk admin"],
     ["413", "Request too large"], ["422", "Invalid input, or a rule the engine refuses"],
     ["429", "Two runs already in flight. Wait the Retry-After seconds"], ["502", "The engine failed"]]
      .map(([status, description]) => [status, { description, content: json(ref("Error")) }]),
  );
  return {
    openapi: "3.1.0",
    info: {
      title: "Trading Labs research API",
      version: SERVER_INFO.version,
      description: "Backtests, validation and studies on your own market data. Every run is recorded in the research ledger. The same tools are served over MCP at /api/mcp.",
    },
    servers: [{ url: origin }],
    security: [{ apiKey: [] }],
    paths: {
      "/api/v1": { get: { operationId: "index", summary: "Check your key and list the tools", responses: { "200": { description: "Tools and research rules" }, "401": failures["401"], "403": failures["403"] } } },
      ...Object.fromEntries(TOOL_NAMES.map((name) => [`/api/v1/tools/${name}`, {
        post: {
          operationId: name,
          summary: TOOL_SPECS[name].title,
          description: TOOL_SPECS[name].description,
          requestBody: { required: true, content: json(toolJsonSchema(name)) },
          responses: { "200": { description: "The tool ran", content: json(ref("Result")) }, ...failures },
        },
      }])),
    },
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "A key from Settings, starting with tl_" } },
      schemas: {
        Result: {
          type: "object", required: ["ok", "summary", "request_id"],
          properties: { ok: { const: true }, summary: { type: "string" }, data: {}, run_id: { type: ["string", "null"] }, request_id: { type: "string" } },
        },
        Error: {
          type: "object", required: ["ok", "error", "code", "request_id"],
          properties: { ok: { const: false }, error: { type: "string" }, code: { type: "string" }, request_id: { type: "string" } },
        },
      },
    },
  };
}
