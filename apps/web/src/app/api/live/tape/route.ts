import "server-only";
import { auth } from "@/auth";
import { readTape } from "@/lib/live/tape";

export const maxDuration = 60;

/** GET: the desk's price tape. */
export async function GET() {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  return Response.json({ items: await readTape(userId) }, { headers: { "Cache-Control": "private, no-store" } });
}
