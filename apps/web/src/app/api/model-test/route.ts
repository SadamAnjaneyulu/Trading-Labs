import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/admin";
import { agentEnv } from "@/lib/agentEnv";
import { configured, firstDecision } from "@/lib/agent";
import { db } from "@/lib/db";
import { lessonsFor } from "@/lib/lessonsDb";
import { dbMeter } from "@/lib/meterDb";
import { CASES, LOOKED_UP, storedName } from "@/lib/modelCases";

export const maxDuration = 200;

const Body = z.object({ provider: z.string(), index: z.number().int().min(0).max(CASES.length - 1), taught: z.boolean().default(false) });

/** One test question to one model, up to five calls. Admins only, since it uses the free allowance. */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id || !isAdminEmail(session.user.email)) return Response.json({ error: "Admins only." }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  const env = agentEnv();
  const provider = configured(env).find((p) => p === parsed.data?.provider);
  if (!parsed.success || !provider) return Response.json({ error: "That model has no key set." }, { status: 400 });

  const test = CASES[parsed.data.index];
  let row: number | undefined;
  const { taught } = parsed.data;
  const lessons = taught ? await lessonsFor(session.user.id, test.history.filter((m) => m.role === "user").map((m) => m.content).join(" ")) : [];
  const step = await firstDecision(test.history, provider, env, LOOKED_UP, test.passes, fetch, dbMeter(storedName(test.name, taught), (id) => { row = id; }), lessons);
  if ("waitMs" in step) return Response.json({ waitMs: step.waitMs });
  if ("error" in step) return Response.json({ error: step.error });
  const passed = test.passes(step);
  if (row !== undefined) await db.agentCall.update({ where: { id: row }, data: { passed } }).catch(() => null);
  const notes = [step.looks && `after ${step.looks} look up${step.looks > 1 ? "s" : ""}`, step.reminded && "after one reminder", step.fromWords && "card filled from the words, not by the model"].filter(Boolean);
  const how = notes.length ? ` (${notes.join(", ")})` : "";
  const did = step.calls[0] ? `${step.calls[0].name} ${JSON.stringify(step.calls[0].args)}` : step.content;
  return Response.json({ passed, did: `${did.slice(0, 300)}${how}` });
}
