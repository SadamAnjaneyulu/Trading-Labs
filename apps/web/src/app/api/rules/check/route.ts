import { checkRulePages } from "@/lib/propFirms/watch";

export const maxDuration = 300;

/**
 * The daily job (vercel.json) that reads the prop firms' rule pages. It returns nothing about anyone. When
 * CRON_SECRET is set anything else is refused; without it a repeat call does no work for 12 hours.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Not allowed", { status: 401 });
  await checkRulePages();
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
