import "server-only";
import { auth } from "@/auth";
import { BreezeFeedError, searchShares, shares } from "@/lib/live/breeze";

export const maxDuration = 90;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** ?q=tata searches every NSE share in ICICI's daily list; ?code=TATSTE reads one. */
export async function GET(req: Request) {
  if (!(await auth())?.user?.id) return reply({ error: "Sign in to search stocks." }, 401);
  const params = new URL(req.url).searchParams;
  const code = params.get("code") ?? "", q = (params.get("q") ?? "").slice(0, 60);
  try {
    const list = await shares();
    const found = code ? list.filter((s) => s.code === code) : searchShares(list, q);
    return reply({ stocks: found.map(({ code, symbol, name }) => ({ code, symbol, name })) });
  } catch (e) {
    if (!(e instanceof BreezeFeedError)) console.error("share search failed", e);
    return reply({ error: e instanceof BreezeFeedError ? e.message : "The stock list could not be read." }, 502);
  }
}
