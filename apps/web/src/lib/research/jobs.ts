import "server-only";
import { after } from "next/server";
import { db } from "@/lib/db";
import type { ToolContext, ToolResult } from "./tools";
export { JOB_TOOLS } from "./specs";

/**
 * A small job queue in Postgres, so a long research call returns at once with a job id instead of holding
 * the client's connection, and a third run waits its turn instead of being refused.
 *
 * The worker runs inside the same Vercel function, after the response is sent (next/server after()), so a
 * single job still has the 300 second limit of the free plan. Jobs of one user run one at a time in
 * submission order; a job that finds both engine slots busy goes back to the queue and is retried.
 * Each drain runs at most one job, so it always fits in its function's time limit; every submit and
 * every get_job starts a drain, so polling a job also moves the queue on.
 */
const BUDGET_MS = 120_000;
const STALE_MS = 6 * 60_000;
const MAX_ATTEMPTS = 20;
const BUSY = "Two runs are already in progress";

type Run = (ctx: ToolContext, name: string, args: unknown) => Promise<ToolResult>;

/** Claim the oldest queued job of a user, unless one of theirs is already running. */
async function claim(userId: string): Promise<{ id: string; tool: string; args: unknown; via: string } | null> {
  await db.job.updateMany({
    where: { userId, status: "running", startedAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: { status: "failed", error: "The worker stopped before the job finished (time limit). Submit it again with a smaller grid or window.", finishedAt: new Date() },
  });
  const rows = await db.$queryRaw<{ id: string; tool: string; args: unknown; via: string }[]>`
    UPDATE "Job" SET status = 'running', "startedAt" = now(), attempts = attempts + 1
    WHERE id = (
      SELECT id FROM "Job" WHERE "userId" = ${userId} AND status = 'queued'
        AND NOT EXISTS (SELECT 1 FROM "Job" r WHERE r."userId" = ${userId} AND r.status = 'running')
      ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING id, tool, args, via`;
  return rows[0] ?? null;
}

/** Run the next queued job of one user. A job that finds the engine busy is retried here for up to BUDGET_MS. */
export async function drain(userId: string, run: Run): Promise<void> {
  const stop = Date.now() + BUDGET_MS;
  while (Date.now() < stop) {
    const job = await claim(userId);
    if (!job) return;
    try {
      const r = await run({ userId, via: job.via as ToolContext["via"] }, job.tool, job.args);
      await db.job.update({ where: { id: job.id }, data: { status: "done", summary: r.summary.slice(0, 60_000), runId: r.runId ?? null, finishedAt: new Date() } });
      return;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const busy = msg.startsWith(BUSY);
      const again = busy && (await db.job.findUnique({ where: { id: job.id }, select: { attempts: true } }))!.attempts < MAX_ATTEMPTS;
      await db.job.update({
        where: { id: job.id },
        data: again ? { status: "queued", startedAt: null } : { status: "failed", error: msg.slice(0, 4000), finishedAt: new Date() },
      });
      if (!again) return;
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

export function scheduleDrain(userId: string, run: Run) {
  after(() => drain(userId, run).catch((e) => console.error("job drain failed", e)));
}
