import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/apiKeys", () => ({
  authenticate: async (req: Request) => req.headers.get("authorization") ? { ok: true, userId: "u1", keyName: "test" } : { ok: false, status: 401, error: "Send your key" },
}));
vi.mock("@/lib/research/tools", () => ({
  runTool: async (_ctx: unknown, name: string) => {
    if (name === "run_backtest") throw new Error("a run is already in progress");
    return { summary: `ran ${name}`, data: { n: 1 } };
  },
}));
vi.mock("@/lib/research/errors", () => ({ toolError: (e: Error) => ({ status: 429, message: e.message }) }));
import { POST } from "@/app/api/v1/tools/[name]/route";
import { GET as spec } from "@/app/api/v1/openapi.json/route";
import { TOOL_NAMES } from "@/lib/research/specs";

const call = (name: string, key = true, body = "{}") =>
  POST(new Request(`https://lab.test/api/v1/tools/${name}`, { method: "POST", headers: key ? { authorization: "Bearer k" } : {}, body }), { params: Promise.resolve({ name }) });

describe("REST API", () => {
  it("answers success and failure in one shape, each with a request id", async () => {
    const good = await call("list_market_data");
    const body = await good.json();
    expect(body).toMatchObject({ ok: true, summary: "ran list_market_data", data: { n: 1 }, run_id: null });
    expect(body.request_id).toBe(good.headers.get("x-request-id"));
    for (const [res, status, code] of [
      [await call("list_market_data", false), 401, "unauthorized"], [await call("nope"), 404, "not_found"],
      [await call("list_market_data", true, "x"), 400, "bad_request"], [await call("run_backtest"), 429, "busy"],
    ] as const) {
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ ok: false, code });
    }
    expect((await call("run_backtest")).headers.get("retry-after")).toBe("30");
  });

  it("describes every tool in an OpenAPI document", async () => {
    const doc = await spec(new Request("https://lab.test/api/v1/openapi.json")).json();
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers).toEqual([{ url: "https://lab.test" }]);
    expect(Object.keys(doc.paths)).toHaveLength(TOOL_NAMES.length + 1);
    expect(doc.paths["/api/v1/tools/validate_strategy"].post.requestBody.content["application/json"].schema.required).toContain("is_end");
  });
});
