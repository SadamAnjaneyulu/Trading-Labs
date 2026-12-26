import { z } from "zod";
import { auth } from "@/auth";
import { optionsSnapshot, OptionsFeedError } from "@/lib/live/deribitFeed";
import { isOptionExpiry, OPTION_COINS } from "@/lib/live/deribitOptions";

export const maxDuration = 20;

const Query = z.object({
  base: z.enum(OPTION_COINS),
  expiry: z.string().refine(isOptionExpiry).optional(),
}).strict();

function reply(body: unknown, status = 200, retryAfter?: number) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (retryAfter) headers.set("Retry-After", String(retryAfter));
  return Response.json(body, { status, headers });
}

export async function GET(req: Request) {
  if (!(await auth())?.user?.id) return reply({ error: "Sign in to the desk to view live crypto options." }, 401);

  const params = new URL(req.url).searchParams;
  const query = Query.safeParse(Object.fromEntries(params));
  if (!query.success || params.getAll("base").length > 1 || params.getAll("expiry").length > 1) {
    return reply({ error: "Choose a coin with Deribit options (BTC, ETH, SOL or XRP) and an option expiry." }, 400);
  }

  try {
    return reply(await optionsSnapshot(query.data.base, query.data.expiry));
  } catch (e) {
    if (e instanceof OptionsFeedError) return reply({ error: e.message }, e.status, e.retryAfter);
    console.error("Deribit live options failed", e);
    return reply({ error: "The desk could not load Deribit options." }, 502, 15);
  }
}
