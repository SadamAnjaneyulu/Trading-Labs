import "server-only";
import { auth } from "@/auth";
import { listChats } from "@/lib/chats";

/** The signed in user's own chats, newest first. */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  const p = new URL(req.url).searchParams;
  const take = Math.min(200, Math.max(1, Number(p.get("take")) || 8));
  return Response.json(await listChats(userId, (p.get("q") ?? "").trim().slice(0, 100), take));
}
