import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { layoutData, layoutName, MOST_LAYOUTS } from "@/lib/live/layouts";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const user = async () => (await auth())?.user?.id;
const signIn = () => reply({ error: "Sign in to keep layouts." }, 401);

/** The signed in person's saved layouts, newest first. */
export async function GET() {
  const userId = await user();
  if (!userId) return signIn();
  const rows = await db.chartLayout.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: MOST_LAYOUTS, select: { name: true, data: true } });
  return reply({ layouts: rows });
}

/** Saves a layout under a name, replacing one of the same name. */
export async function PUT(req: Request) {
  const userId = await user();
  if (!userId) return signIn();
  const text = await req.text();
  if (text.length > 100_000) return reply({ error: "That layout is too large to keep. Delete some drawings." }, 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return reply({ error: "That layout could not be read." }, 400); }
  const input = z.object({ name: layoutName, data: layoutData }).strict().safeParse(body);
  if (!input.success) return reply({ error: "Give the layout a name of up to 40 letters." }, 400);
  const { name, data } = input.data;
  const at = { userId_name: { userId, name } };
  if (!(await db.chartLayout.findUnique({ where: at, select: { id: true } })) && (await db.chartLayout.count({ where: { userId } })) >= MOST_LAYOUTS) {
    return reply({ error: `You can keep ${MOST_LAYOUTS} layouts. Delete one first.` }, 409);
  }
  await db.chartLayout.upsert({ where: at, create: { userId, name, data }, update: { data } });
  return reply({ name });
}

export async function DELETE(req: Request) {
  const userId = await user();
  if (!userId) return signIn();
  const name = layoutName.safeParse(new URL(req.url).searchParams.get("name"));
  if (!name.success) return reply({ error: "Choose a layout." }, 400);
  await db.chartLayout.deleteMany({ where: { userId, name: name.data } });
  return reply({ name: name.data });
}
