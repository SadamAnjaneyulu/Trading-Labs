"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth, requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { listRunTrades, lockStart, runTool } from "@/lib/research/tools";
import type { ListedTrade } from "@/lib/research/tradeStats";
import { licensedRefusal } from "@/lib/licensed";
import { sameTrades, tradeZone } from "@/lib/tradeList";
import { openHeldBack } from "@/lib/research/universe";
import { engine, type TradeMonteCarlo } from "@/lib/engine";
import { withEngineSlot } from "@/lib/slots";
import { toolError } from "@/lib/research/errors";
import { editPlan, editRequest, type EditForm } from "@/lib/runEdit";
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

export type RunTrades = { trades: ListedTrade[]; zone: string; futures: boolean; in_sample_to: string | null; of_all: number | null; matches: boolean | null };

/** Every trade of one version with its prices. Licensed markets' prices go to admins only. */
export async function runTrades(input: { runId: string; combination: number }): Promise<{ ok: true; data: RunTrades } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const d = z.object({ runId: z.string().min(1).max(40), combination: z.number().int().min(1) }).parse(input);
    const stored = await db.searchRun.findFirst({ where: { id: d.runId, userId }, select: { dataset: true, summary: true } });
    const market = String((stored?.dataset as { market?: unknown } | null)?.market ?? "");
    const refused = licensedRefusal(market, (await auth())?.user?.email);
    if (refused) return { ok: false, error: refused };
    const { req, isEnd, x, trades, truncated } = await listRunTrades(userId, d.runId, d.combination);
    const summary = stored?.summary as { kind?: string; curve?: { exit_ts: string; pnl: number }[] } | null;
    // Only a run of the gated tests keeps its trades. Others are compared by their totals in the charts above.
    const matches = summary?.kind === "checks" ? sameTrades(summary.curve, trades) : null;
    return { ok: true, data: { trades, zone: tradeZone(req.market, req.hours), futures: req.market === "cme", in_sample_to: isEnd, of_all: truncated ? x.total_trades : null, matches } };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}

/** Four resamplings of one version's rebuilt trades. The trades come from the server, never from the browser. */
export async function runMonteCarlo(input: { runId: string; combination: number }): Promise<{ ok: true; data: TradeMonteCarlo & { in_sample_to: string | null; of_all: number | null } } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const d = z.object({ runId: z.string().min(1).max(40), combination: z.number().int().min(1) }).parse(input);
    const r = await runTool({ userId, via: "app" }, "get_run_trades", { id: d.runId, combination: d.combination, limit: 1 });
    const x = r.data as { curve: { pnl: number }[]; capital: number; in_sample_to: string | null; all: number; truncated: boolean };
    const made = await withEngineSlot(userId, () => engine.tradeMonteCarlo({ pnl: x.curve.map((t) => t.pnl), capital: x.capital }));
    return { ok: true, data: { ...made, in_sample_to: x.in_sample_to, of_all: x.truncated ? x.all : null } };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}

const scalar = z.union([z.number(), z.string().max(40), z.boolean()]);
const short = z.string().max(64);
const formSchema = z.object({
  market: short, symbol: short, timeframe: z.string().trim().max(16), start: z.union([z.literal(""), z.iso.date()]), end: z.union([z.literal(""), z.iso.date()]),
  code: z.string().max(20_000).optional(), params: z.record(z.string().max(80), z.union([scalar, z.array(scalar).max(500)])),
  cost_per_contract: short, slippage_points: short, fee_pct: short,
});

/** Tests a stored run again with the changes of its form: one version through every test, several as a search. Always a new run and a new try. */
export async function editRun(input: { runId: string; version?: number; form: EditForm }): Promise<{ ok: true; data: { runId: string } } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const d = z.object({ runId: z.string().min(1).max(40), version: z.number().int().min(1).optional(), form: formSchema }).parse(input);
    const run = await db.searchRun.findFirst({ where: { id: d.runId, userId }, select: { grid: true, dataset: true, summary: true } });
    const first = run && editPlan(run, d.version);
    if (!run || !first) return { ok: false, error: "That run has no rules on file to change. Ask the agent instead." };
    const locked = Boolean(await lockStart(userId, first));
    const made = editRequest(editPlan(run, d.version, locked)!, d.form, locked);
    if ("error" in made) return { ok: false, error: made.error };
    const r = await runTool({ userId, via: "app", editedFrom: d.runId }, "test_idea", made.args);
    if (!r.runId) return { ok: false, error: "The test ran but could not be saved. Try again." };
    revalidatePath("/app", "layout");
    return { ok: true, data: { runId: r.runId } };
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? e.issues[0].message : toolError(e).message };
  }
}

/** Takes a run out of every list, or puts it back. The row stays, because every try must keep counting. */
export async function setRunDeleted(id: string, deleted: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const r = await db.searchRun.updateMany({ where: { id: z.string().min(1).max(40).parse(id), userId }, data: { deletedAt: deleted ? new Date() : null } });
    if (!r.count) return { ok: false, error: "Run not found" };
    revalidatePath("/app", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}

/** The user's own click: shows the held back half of an all stocks test. No agent or API path calls it. */
export async function openAllStocksHeldBack(runId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const run = await db.searchRun.findFirst({ where: { id: z.string().min(1).max(40).parse(runId), userId } });
    if (!run || (run.summary as { kind?: string } | null)?.kind !== "universe") return { ok: false, error: "No such run." };
    await openHeldBack(userId, run);
    revalidatePath(`/app/runs/${run.id}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: toolError(e).message };
  }
}
