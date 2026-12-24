import { authenticate } from "@/lib/apiKeys";
import { apiError, apiOk } from "@/lib/apiReply";
import { db } from "@/lib/db";
import { checkIn, OVER } from "@/lib/platform";

/** The connector on the user's computer reports here and is told what to run. It always calls us; we never call it. */
export async function POST(req: Request) {
  const a = await authenticate(req);
  if (!a.ok) return apiError(a.status, a.error);
  if (Number(req.headers.get("content-length") || Infinity) > 16_384) return apiError(413, "The check in is too large.");
  const parsed = checkIn.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid check in.");
  const { name, platform, account, instrument, status } = parsed.data;
  const seen = { platform, account, instrument, status, seenAt: new Date() };
  const key = { userId_name: { userId: a.userId, name } };
  const select = { id: true, running: true, revision: true, stops: true, strategy: true } as const;
  let row = await db.platformRunner.upsert({ where: key, create: { userId: a.userId, name, ...seen }, update: seen, select });
  if (row.running && OVER.includes(status.state) && status.revision === row.revision) {
    await db.platformRunner.updateMany({ where: { id: row.id, revision: status.revision }, data: { running: false } });
    row = { ...row, running: false };
  }
  return apiOk(row);
}
