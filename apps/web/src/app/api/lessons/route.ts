import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { refusedLesson } from "@/lib/lessons";

const Add = z.object({ asked: z.string().max(60_000), text: z.string() });
const Change = z.object({ id: z.number().int().positive(), text: z.string().optional(), active: z.boolean().optional() });
const Remove = z.object({ id: z.number().int().positive() });

const fail = (error: string, status = 400) => Response.json({ error }, { status });

/** The signed in admin's id and the body, or the refusal to send back. */
async function open<T>(req: Request, schema: z.ZodType<T>): Promise<{ userId: string; body: T } | Response> {
  const session = await auth();
  if (!session?.user?.id || !isAdminEmail(session.user.email)) return fail("Admins only.", 403);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  return parsed.success ? { userId: session.user.id, body: parsed.data } : fail("That could not be read.");
}

export async function POST(req: Request) {
  const got = await open(req, Add);
  if (got instanceof Response) return got;
  const text = got.body.text.trim(), refused = refusedLesson(text);
  if (refused) return fail(refused);
  if ((await db.lesson.count({ where: { userId: got.userId } })) >= 100) return fail("You have 100 lessons. Delete one in Settings first.");
  await db.lesson.create({ data: { userId: got.userId, asked: got.body.asked.slice(0, 500), text } });
  return Response.json({ ok: true });
}

export async function PATCH(req: Request) {
  const got = await open(req, Change);
  if (got instanceof Response) return got;
  const { id, active } = got.body, text = got.body.text?.trim();
  const refused = text === undefined ? null : refusedLesson(text);
  if (refused) return fail(refused);
  const r = await db.lesson.updateMany({ where: { id, userId: got.userId }, data: { text, active } });
  return r.count ? Response.json({ ok: true }) : fail("That lesson was not found.", 404);
}

export async function DELETE(req: Request) {
  const got = await open(req, Remove);
  if (got instanceof Response) return got;
  await db.lesson.deleteMany({ where: { id: got.body.id, userId: got.userId } });
  return Response.json({ ok: true });
}
