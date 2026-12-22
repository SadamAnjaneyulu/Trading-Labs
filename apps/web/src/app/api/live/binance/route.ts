import { z } from "zod";
import { auth } from "@/auth";
import { binanceSnapshot, BinanceFeedError } from "@/lib/live/binanceFeed";
import { BINANCE_ASSETS, isBinanceExpiry } from "@/lib/live/binanceOptions";

export const maxDuration = 20;

const Query = z.object({
  base: z.enum(BINANCE_ASSETS),
  expiry: z.string().refine(isBinanceExpiry).optional(),
}).strict();

function reply(body: unknown, status = 200, retryAfter?: number) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (retryAfter) headers.set("Retry-After", String(retryAfter));
  return Response.json(body, { status, headers });
}

export async function GET(req: Request) {
  if (!(await auth())?.user?.id) return reply({ error: "Sign in to the desk to view live Binance options." }, 401);

  const params = new URL(req.url).searchParams;
  const query = Query.safeParse(Object.fromEntries(params));
  if (!query.success || params.getAll("base").length > 1 || params.getAll("expiry").length > 1) {
    return reply({ error: "Choose a supported Binance underlying and an option expiry." }, 400);
  }

  try {
    return reply(await binanceSnapshot(query.data.base, query.data.expiry));
  } catch (e) {
    if (e instanceof BinanceFeedError) return reply({ error: e.message }, e.status, e.retryAfter);
    console.error("Binance live options failed", e);
    return reply({ error: "The desk could not load Binance options." }, 502, 15);
  }
}
