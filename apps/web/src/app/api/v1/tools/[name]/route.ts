import "server-only";
import { authenticate } from "@/lib/apiKeys";
import { isToolName } from "@/lib/research/specs";
import { runTool } from "@/lib/research/tools";
import { toolError } from "@/lib/research/errors";

export const maxDuration = 300;

/** Run one research tool. Body: the tool's arguments. Answer: { ok, summary, data, run_id } or { ok: false, error }. */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const a = await authenticate(req);
  if (!a.ok) return Response.json({ ok: false, error: a.error }, { status: a.status });
  const { name } = await params;
  if (!isToolName(name)) return Response.json({ ok: false, error: `Unknown tool ${name}. GET /api/v1 lists them.` }, { status: 404 });
  if (Number(req.headers.get("content-length") ?? "0") > 4 * 1024 * 1024) return Response.json({ ok: false, error: "Request too large" }, { status: 413 });
  const args = await req.json().catch(() => undefined);
  if (args === undefined) return Response.json({ ok: false, error: "The body must be JSON (use {} for tools without arguments)." }, { status: 400 });
  try {
    const r = await runTool({ userId: a.userId, via: "api", client: `key ${a.keyName}` }, name, args);
    return Response.json({ ok: true, summary: r.summary, data: r.data, run_id: r.runId ?? null }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const { status, message } = toolError(e);
    return Response.json({ ok: false, error: message }, { status });
  }
}
