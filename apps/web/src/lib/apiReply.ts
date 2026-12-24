import { randomUUID } from "node:crypto";

/**
 * One shape for every REST answer. Success is { ok: true, ..., request_id }. Failure is
 * { ok: false, error, code, request_id }: `error` is for people, `code` is stable for programs.
 */
const CODES: Record<number, string> = {
  400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "too_large",
  422: "invalid_input", 429: "busy", 500: "internal", 502: "engine_error", 503: "unavailable",
};
/** A run slot frees up when an earlier run ends, usually within this many seconds. */
const RETRY_SECONDS = "30";

export const requestId = () => `req_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

function headers(id: string, status: number): Record<string, string> {
  return {
    "cache-control": "private, no-store", "x-request-id": id,
    ...(status === 429 ? { "retry-after": RETRY_SECONDS } : {}),
    ...(status === 401 ? { "www-authenticate": 'Bearer realm="trading-labs"' } : {}),
  };
}

export function apiOk(body: Record<string, unknown>, id = requestId(), status = 200) {
  return Response.json({ ok: true, ...body, request_id: id }, { status, headers: headers(id, status) });
}

export function apiError(status: number, error: string, id = requestId()) {
  return Response.json({ ok: false, error, code: CODES[status] ?? "error", request_id: id }, { status, headers: headers(id, status) });
}

/** One line per call, without arguments or results, so a problem can be traced by its request id. */
export function apiLog(entry: { id: string; via: "api" | "mcp"; key: string; tool: string; ms: number; ok: boolean }) {
  console.info(JSON.stringify({ event: "tool_call", ...entry }));
}
