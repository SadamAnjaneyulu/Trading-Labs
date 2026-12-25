"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { connected, sameMarket, strategyFromRun } from "@/lib/platform";

/** The user's own presses. No agent, API or MCP path calls any of these. */
type Result = { ok: true } | { ok: false; error: string };
const id = z.string().min(1).max(40);

async function act(fn: (userId: string) => Promise<string | void>): Promise<Result> {
  try {
    const error = await fn(await requireUserId());
    revalidatePath("/app/live");
    return error ? { ok: false, error } : { ok: true };
  } catch (e) {
    console.error("platform action failed", e);
    return { ok: false, error: "That did not work. Try again." };
  }
}

export async function chooseStrategy(runnerId: string, runId: string, version: number): Promise<Result> {
  return act(async (userId) => {
    const run = await db.searchRun.findFirst({ where: { id: id.parse(runId), userId, deletedAt: null } });
    if (!run) return "No stored test with that id.";
    const got = strategyFromRun(run, z.number().int().min(1).max(10_000).parse(version));
    if (!got.ok) return got.reason;
    const runner = await db.platformRunner.findFirst({ where: { id: id.parse(runnerId), userId }, select: { instrument: true, status: true } });
    if (!runner) return "That computer is not listed any more.";
    const market = (runner.status as { market?: string } | null)?.market ?? runner.instrument;
    if (!sameMarket(got.spec.symbol, market)) return `This was tested on ${got.spec.symbol}, but that computer trades ${runner.instrument}.`;
    const changed = await db.platformRunner.updateMany({
      where: { id: id.parse(runnerId), userId, running: false },
      data: { strategy: got.spec, label: got.label },
    });
    if (!changed.count) return "Stop it first, then change the strategy.";
  });
}

export async function runOnPlatform(runnerId: string): Promise<Result> {
  return act(async (userId) => {
    const r = await db.platformRunner.findFirst({ where: { id: id.parse(runnerId), userId } });
    if (!r) return "That computer is not listed any more.";
    if (!connected(r.seenAt)) return "The program on your computer is not connected.";
    if (!(r.status as { run_from_site?: boolean }).run_from_site) return "Starting from the site is switched off in that computer's settings.";
    if (!r.strategy) return "Choose a strategy first.";
    await db.platformRunner.update({ where: { id: r.id }, data: { running: true, revision: { increment: 1 } } });
  });
}

export async function stopOnPlatform(runnerId: string): Promise<Result> {
  return act(async (userId) => {
    // Always recorded, connected or not: the computer acts on it at its next check in.
    await db.platformRunner.updateMany({ where: { id: id.parse(runnerId), userId }, data: { running: false, revision: { increment: 1 }, stops: { increment: 1 } } });
  });
}

export async function forgetRunner(runnerId: string): Promise<Result> {
  return act(async (userId) => {
    await db.platformRunner.deleteMany({ where: { id: id.parse(runnerId), userId, running: false } });
  });
}
