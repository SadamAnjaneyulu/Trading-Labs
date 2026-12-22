"use server";

import { z } from "zod";
import { requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { runTool } from "@/lib/research/tools";
import { toolError } from "@/lib/research/errors";
import { sameResult } from "@/lib/runView";

export type RunCharts = {
  curve: { exit_ts: string; pnl: number }[]; capital: number; total: number; exit_reasons: Record<string, number>;
  in_sample_to: string | null; matches: boolean;
};

type Stored = Parameters<typeof sameResult>[0];

/** The gated tests on one version of a stored run, stored as their own run. */
export async function runAllChecks(input: { runId: string; combination: number; isEnd: string; goPast?: string[] }): Promise<{ ok: true; data: { runId: string } } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const d = z.object({ runId: z.string().min(1).max(40), combination: z.number().int().min(1), isEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give a date"), goPast: z.array(z.string().max(20)).max(6).optional() }).parse(input);
    const r = await runTool({ userId, via: "app" }, "run_checks", { id: d.runId, combination: d.combination, is_end: d.isEnd, go_past: d.goPast });
    if (!r.runId) return { ok: false, error: "The tests ran but could not be saved. Try again." };
    return { ok: true, data: { runId: r.runId } };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}

/** Rebuilds one combination's trades from the run's stored request, under the same rules as the agent's trade list. */
export async function runCharts(input: { runId: string; combination: number }): Promise<{ ok: true; data: RunCharts } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const d = z.object({ runId: z.string().min(1).max(40), combination: z.number().int().min(1) }).parse(input);
    const r = await runTool({ userId, via: "app" }, "get_run_trades", { id: d.runId, combination: d.combination, limit: 1 });
    const x = r.data as Omit<RunCharts, "matches" | "total"> & { all: number; metrics: Stored };
    const stored = await db.searchRun.findFirst({ where: { id: d.runId, userId }, select: { summary: true } });
    const row = (stored?.summary as { rows?: { metrics?: Stored; in_sample?: Stored }[] } | null)?.rows?.[d.combination - 1];
    const before = row?.in_sample ?? row?.metrics;
    return { ok: true, data: { curve: x.curve, capital: x.capital, total: x.all, exit_reasons: x.exit_reasons ?? {}, in_sample_to: x.in_sample_to, matches: Boolean(before && sameResult(before, x.metrics)) } };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}
