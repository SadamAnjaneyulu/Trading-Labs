import "server-only";
import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/admin";
import { readTape } from "@/lib/live/tape";

export const maxDuration = 60;

/** GET: the desk's price tape. */
export async function GET() {
  const user = (await auth())?.user;
  if (!user?.id) return Response.json({ error: "Sign in first." }, { status: 401 });
  return Response.json({ items: await readTape(user.id, isAdminEmail(user.email)) }, { headers: { "Cache-Control": "private, no-store" } });
}
