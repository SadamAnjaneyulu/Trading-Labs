import "server-only";
import { authenticate } from "@/lib/apiKeys";
import { handleMcp, SUPPORTED_VERSIONS } from "@/lib/mcp";
import { apiLog, requestId } from "@/lib/apiReply";
import { runTool } from "@/lib/research/tools";
import { toolError } from "@/lib/research/errors";

// Validation runs and sandboxed code can take minutes: allow the full 300 s of a Vercel Hobby function.
export const maxDuration = 300;

const MAX_BODY = 4 * 1024 * 1024;

function unauthorized(status: number, message: string) {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status, headers: status === 401 ? { "www-authenticate": 'Bearer realm="trading-labs"' } : {} },
  );
}

export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return unauthorized(a.status, a.error);
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, { status: 413 });
  // The transport requires a 400 for a protocol version the server does not speak.
  const version = req.headers.get("mcp-protocol-version");
  if (version && !SUPPORTED_VERSIONS.includes(version))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Unsupported MCP protocol version. Supported: ${SUPPORTED_VERSIONS.join(", ")}` } }, { status: 400 });
  const id = requestId();
  const body = await req.json().catch(() => undefined);
  const out = await handleMcp(body, {
    call: async (name, args) => {
      const started = Date.now();
      const done = (ok: boolean) => apiLog({ id, via: "mcp", key: a.keyName, tool: name, ms: Date.now() - started, ok });
      try {
        const r = await runTool({ userId: a.userId, via: "mcp", client: `key ${a.keyName}` }, name as Parameters<typeof runTool>[1], args);
        done(true);
        return r;
      } catch (e) {
        done(false);
        throw e;
      }
    },
    errorOf: toolError,
  });
  if (out === null) return new Response(null, { status: 202 });
  return Response.json(out, { headers: { "cache-control": "no-store", "x-request-id": id } });
}

// Stateless server: no server sent event stream and no sessions to end.
const notAllowed = () => new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
