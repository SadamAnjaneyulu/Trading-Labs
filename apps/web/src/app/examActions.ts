"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { toolError } from "@/lib/research/errors";
import { examChoices, freezeIdea, sitExam, sitFrozen, waited, type ExamChoices } from "@/lib/research/exam";
import { restartStocks, sitStocks, stockChoice, stockProgress, type StockChoice, type StockProgress } from "@/lib/research/stockExam";

/** The user's own presses around the final exam. No agent, API or MCP path calls any of these. */
type Result<T> = { ok: true; data: T } | { ok: false; error: string };
const id = z.string().min(1).max(40);

async function act<T>(fn: (userId: string) => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn(await requireUserId()) };
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? e.issues[0].message : toolError(e).message };
  }
}

export type Exams = ExamChoices & { stocks: StockChoice };

export async function loadExams(runId: string, different: boolean): Promise<Result<Exams>> {
  return act(async (userId) => {
    const run = id.parse(runId), other = z.boolean().parse(different);
    const choices = await examChoices(userId, run, other);
    return { ...choices, stocks: await stockChoice(userId, run, other) };
  });
}

export async function startExam(input: { runId: string; first: string; last: string; different: boolean }): Promise<Result<{ runId: string }>> {
  return act(async (userId) => {
    const runId = await sitExam(userId, z.object({ runId: id, first: z.iso.date(), last: z.iso.date(), different: z.boolean() }).parse(input));
    revalidatePath("/app", "layout");
    return { runId };
  });
}

/** Draws the stocks and starts the exam on GitHub. */
export async function startStocks(input: { runId: string; first: string; last: string; different: boolean }): Promise<Result<null>> {
  return act(async (userId) => {
    await sitStocks(userId, z.object({ runId: id, first: z.iso.date(), last: z.iso.date(), different: z.boolean() }).parse(input));
    revalidatePath("/app", "layout");
    return null;
  });
}

export async function stocksSoFar(examId: string): Promise<Result<StockProgress>> {
  return act(async (userId) => {
    const r = await stockProgress(userId, id.parse(examId));
    if (r.resultId) revalidatePath("/app", "layout");
    return r;
  });
}

export async function restart(examId: string): Promise<Result<null>> {
  return act(async (userId) => { await restartStocks(userId, id.parse(examId)); return null; });
}

export async function freeze(runId: string, days: number): Promise<Result<null>> {
  return act(async (userId) => {
    await freezeIdea(userId, id.parse(runId), z.number().int().min(1).max(2000).parse(days));
    revalidatePath("/app", "layout");
    return null;
  });
}

export async function daysSoFar(examId: string): Promise<Result<{ have: number; days: number }>> {
  return act((userId) => waited(userId, id.parse(examId)));
}

export async function startFrozen(examId: string): Promise<Result<{ runId: string }>> {
  return act(async (userId) => {
    const runId = await sitFrozen(userId, id.parse(examId));
    revalidatePath("/app", "layout");
    return { runId };
  });
}

/** A short label of the user's own on a run, such as "wrong rule". It changes nothing about what the run counts for. */
export async function setRunNote(runId: string, note: string): Promise<Result<null>> {
  return act(async (userId) => {
    const text = z.string().trim().max(120, "Keep the label under 120 characters.").parse(note);
    const r = await db.searchRun.updateMany({ where: { id: id.parse(runId), userId }, data: { note: text || null } });
    if (!r.count) throw new z.ZodError([{ code: "custom", message: "Run not found", path: [], input: runId }]);
    revalidatePath("/app", "layout");
    return null;
  });
}
