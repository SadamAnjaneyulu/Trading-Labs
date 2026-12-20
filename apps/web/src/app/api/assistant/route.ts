import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { runAgent } from "@/lib/ai";
import { makeToolRunner } from "@/lib/agentTools";
import { isAdminEmail } from "@/lib/admin";

// Up to 5 model calls plus backtests: allow the full 300 s of a Vercel Hobby function.
export const maxDuration = 300;

const Body = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(60_000) }))
    .min(1)
    .max(100),
  page: z.string().max(60).optional(),
});


export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return Response.json({ ok: false, error: "Sign in first." }, { status: 401 });
  // Only the desk's admins can use the agent, so nobody else can use up the free daily quota.
  if (!isAdminEmail(session.user?.email)) return Response.json({ ok: false, error: "The assistant is only open to the desk's admins." }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "That message could not be read." }, { status: 400 });
  const reply = await runAgent(
    parsed.data.messages,
    { GROQ_API_KEY: process.env.GROQ_API_KEY, CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN },
    makeToolRunner(userId),
    fetch,
    parsed.data.page,
  );
  return Response.json(reply, { status: reply.ok ? 200 : 503 });
}
