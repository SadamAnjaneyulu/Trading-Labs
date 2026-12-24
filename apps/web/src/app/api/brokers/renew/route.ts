import { renewAll } from "@/lib/brokers/session";

export const maxDuration = 300;

/**
 * The scheduled job (vercel.json, twice a day) that keeps Dhan logins alive while nobody has the
 * site open. It returns no account data. When CRON_SECRET is set, Vercel sends it and anything else is
 * refused; without it the call is still harmless, because a login is only renewed when it is due.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Not allowed", { status: 401 });
  await renewAll();
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
