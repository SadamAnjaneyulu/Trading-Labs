import "server-only";
import { auth } from "@/auth";
import { deleteChat, openChat } from "@/lib/chats";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  const before = Number(new URL(req.url).searchParams.get("before")) || undefined;
  const chat = await openChat(userId, (await params).id.slice(0, 40), before);
  return chat ? Response.json(chat) : Response.json({ error: "That chat was not found." }, { status: 404 });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  return (await deleteChat(userId, (await params).id.slice(0, 40))) ? Response.json({ ok: true }) : Response.json({ error: "That chat was not found." }, { status: 404 });
}
