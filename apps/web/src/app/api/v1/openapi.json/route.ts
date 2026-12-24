import "server-only";
import { openApi } from "@/lib/openapi";

/** No key needed: it describes the API and holds no account data, so Postman and code generators can read it. */
export function GET(req: Request) {
  return Response.json(openApi(new URL(req.url).origin), { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
}
