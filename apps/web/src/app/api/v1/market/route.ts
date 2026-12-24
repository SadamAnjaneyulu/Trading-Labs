import { z } from "zod";
import { auth } from "@/auth";
import { authenticate } from "@/lib/apiKeys";
import { db } from "@/lib/db";
import { maxAge, validateRows } from "@/lib/market";
import { apiError } from "@/lib/apiReply";

const kind = z.enum(["depth","iv"]);
const input = z.object({
  kind, symbol: z.string().trim().min(1).max(150).regex(/^[A-Za-z0-9|:_./ &+-]+$/),
  provider: z.enum(["Groww","Zerodha","ICICI Direct"]), clock: z.enum(["exchange","observed"]).default("observed"),
  at: z.iso.datetime({offset:true}), rows: z.array(z.array(z.number()).max(4)).max(3600),
}).strict();
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status,a.error);
  if (!(Number(req.headers.get("content-length")) > 0 && Number(req.headers.get("content-length")) <= 300000))
    return apiError(413,"Provide a content length of at most 300 KB.");
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400,"Invalid market snapshot.");
  const {kind,provider,symbol,at,clock,rows} = parsed.data;
  if (kind === "iv" && (provider !== "Groww" || !/:(CE|PE)$/.test(symbol)))
    return apiError(400,"Include a Groww option side in the IV stream key.");
  const observed = new Date(at);
  const age = Date.now()-observed.getTime();
  if (age < -2000 || age > maxAge(kind)) return apiError(409,"Stale or future snapshot.");
  try { validateRows(kind,rows); }
  catch (e) { return apiError(400,e instanceof Error ? e.message : "Invalid rows."); }
  // A single conditional write prevents overlapping submissions from moving the clock backwards.
  const count = await db.$executeRaw`
    INSERT INTO "MarketFrame" ("userId","kind","provider","symbol","at","clock","rows")
    VALUES (${a.userId},${kind},${provider},${symbol},${observed},${clock},${JSON.stringify(rows)}::jsonb)
    ON CONFLICT ("userId","kind","provider","symbol") DO UPDATE
      SET "at"=EXCLUDED."at", "rows"=EXCLUDED."rows", "clock"=EXCLUDED."clock"
      WHERE "MarketFrame"."at" < EXCLUDED."at"`;
  return count ? reply({accepted:true}) : apiError(409,"Duplicate or out-of-order snapshot.");
}

export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({error:"Sign in to view your market feed."},401);
  const params = new URL(req.url).searchParams;
  const parsed = kind.safeParse(params.get("kind"));
  if (!parsed.success) return reply({error:"Select depth or IV."},400);
  const where = {userId,kind:parsed.data};
  const sources = await db.marketFrame.findMany({
    where, select:{provider:true,symbol:true,at:true,clock:true},orderBy:{at:"desc"},take:100,
  });
  const source = params.has("symbol") ? sources.find(s => s.symbol === params.get("symbol") && s.provider === params.get("provider")) : sources[0];
  const selected = source ? await db.marketFrame.findUnique({
    where:{userId_kind_provider_symbol:{...where,provider:source.provider,symbol:source.symbol}},
    select:{provider:true,symbol:true,at:true,clock:true,rows:true},
  }) : null;
  return reply({sources,selected});
}
