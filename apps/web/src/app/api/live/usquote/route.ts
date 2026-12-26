import "server-only";
import { auth } from "@/auth";
import { usLiveRefusal } from "@/lib/licensed";
import { UsFeedError, usInstrument, usQuote } from "@/lib/live/usLive";

export const maxDuration = 20;

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** GET ?product=index&symbol=SPX or ?product=stock&symbol=AAPL: the newest price and its time. */
export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return reply({ error: "Sign in to view US prices." }, 401);
  const refused = usLiveRefusal(session.user.email);
  if (refused) return reply({ error: refused }, 403);
  const params = new URL(req.url).searchParams;
  const instrument = usInstrument(params.get("product"), params.get("symbol") ?? "");
  if (!instrument) return reply({ error: "Choose a US index or ticker." }, 400);
  try {
    return reply(await usQuote(instrument));
  } catch (e) {
    if (!(e instanceof UsFeedError)) console.error("us quote failed", e);
    return reply({ error: e instanceof UsFeedError ? e.message : "The US price request failed." }, 502);
  }
}
