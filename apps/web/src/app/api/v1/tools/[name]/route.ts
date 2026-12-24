import "server-only";
import { authenticate } from "@/lib/apiKeys";
import { isToolName } from "@/lib/research/specs";
import { runTool } from "@/lib/research/tools";
import { toolError } from "@/lib/research/errors";
import { apiError, apiLog, apiOk, requestId } from "@/lib/apiReply";

export const maxDuration = 300;

/** Run one research tool. Body: the tool's arguments. Answer: { ok, summary, data, run_id, request_id }. */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const id = requestId();
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status, a.error, id);
  const { name } = await params;
  if (!isToolName(name)) return apiError(404, `Unknown tool ${name}. GET /api/v1 lists them.`, id);
  if (Number(req.headers.get("content-length") ?? "0") > 4 * 1024 * 1024) return apiError(413, "Request too large", id);
  const args = await req.json().catch(() => undefined);
  if (args === undefined) return apiError(400, "The body must be JSON (use {} for tools without arguments).", id);
  const started = Date.now();
  const done = (ok: boolean) => apiLog({ id, via: "api", key: a.keyName, tool: name, ms: Date.now() - started, ok });
  try {
    const r = await runTool({ userId: a.userId, via: "api", client: `key ${a.keyName}` }, name, args);
    done(true);
    return apiOk({ summary: r.summary, data: r.data, run_id: r.runId ?? null }, id);
  } catch (e) {
    done(false);
    const { status, message } = toolError(e);
    return apiError(status, message, id);
  }
}
