import { auth } from "@/auth";
import { db } from "@/lib/db";

/** Everything of this user's that the desk cannot rebuild, as one JSON file. Streamed, so its size is not capped. */
export async function GET() {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in to download a backup." }, { status: 401 });
  const mine = { where: { userId } };
  const [strategies, settings, ruleSets, instruments, runs] = await Promise.all([
    db.strategy.findMany({
      ...mine,
      include: {
        ledger: true, forwardSnapshot: true,
        trades: { select: { tsText: true, day: true, secs: true, seq: true, pnl: true, mae: true, mfe: true }, orderBy: { seq: "asc" } },
      },
    }),
    db.settings.findUnique(mine),
    db.ruleSet.findMany(mine),
    db.instrument.findMany(mine),
    db.searchRun.findMany({ ...mine, orderBy: { createdAt: "asc" } }),
  ]);
  const text = JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), strategies, gates: settings?.gates ?? null, ruleSets, instruments, runs });
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 65_536) c.enqueue(bytes.subarray(i, i + 65_536));
      c.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" } });
}
