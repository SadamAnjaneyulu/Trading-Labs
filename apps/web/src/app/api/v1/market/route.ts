import { z } from "zod";
import { auth } from "@/auth";
import { authenticate } from "@/lib/apiKeys";
import { db } from "@/lib/db";
import { maxAge, validateRows } from "@/lib/market";

const kind = z.enum(["depth","iv"]);
const input = z.object({
  kind, symbol: z.string().trim().min(1).max(150).regex(/^[A-Za-z0-9|:_./ &+-]+$/),
  provider: z.enum(["Groww","Zerodha","ICICI Direct"]), clock: z.enum(["exchange","observed"]).default("observed"),
  at: z.iso.datetime({offset:true}), rows: z.array(z.array(z.number()).max(4)).max(3600),
}).strict();
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return reply({error:a.error},a.status);
  if (!(Number(req.headers.get("content-length")) > 0 && Number(req.headers.get("content-length")) <= 300000))
    return reply({error:"Provide a content length of at most 300 KB."},413);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({error:"Invalid market snapshot."},400);
  const {kind,provider,symbol,at,clock,rows} = parsed.data;
  if (kind === "iv" && (provider !== "Groww" || !/:(CE|PE)$/.test(symbol)))
    return reply({error:"Include a Groww option side in the IV stream key."},400);
  const observed = new Date(at);
  const age = Date.now()-observed.getTime();
  if (age < -2000 || age > maxAge(kind)) return reply({error:"Stale or future snapshot."},409);
  try { validateRows(kind,rows); }
  catch (e) { return reply({error:e instanceof Error ? e.message : "Invalid rows."},400); }
  // A single conditional write prevents overlapping submissions from moving the clock backwards.
  const count = await db.$executeRaw`
    INSERT INTO "MarketFrame" ("userId","kind","provider","symbol","at","clock","rows")
    VALUES (${a.userId},${kind},${provider},${symbol},${observed},${clock},${JSON.stringify(rows)}::jsonb)
    ON CONFLICT ("userId","kind","provider","symbol") DO UPDATE
      SET "at"=EXCLUDED."at", "rows"=EXCLUDED."rows", "clock"=EXCLUDED."clock"
      WHERE "MarketFrame"."at" < EXCLUDED."at"`;
  return count ? reply({accepted:true}) : reply({error:"Duplicate or out-of-order snapshot."},409);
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
