import "server-only";
import { auth } from "@/auth";
import { stopAnswer } from "@/lib/chats";

/** Stops the answer the signed in user's chat is working on. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  return Response.json({ stopped: await stopAnswer(userId, (await params).id.slice(0, 40)) });
}
