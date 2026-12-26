import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { db } from "./db";
import { editPlan, ruleLine } from "./runEdit";
import { connected, strategyFromRun, versions, type Status } from "./platform";
import { glance, runTitle, verdict } from "./runView";
import { DEFAULT_GATES, type DeskMetrics, type GateThresholds, type Validation } from "./constants";

/** Pages render in parallel with the layout's sign in check, so reads redirect instead of throwing. */
async function requireUserId(): Promise<string> {
  const id = (await auth())?.user?.id;
  if (!id) redirect("/login");
  return id;
}

/** Shape the UI works with: Prisma Json columns typed. */
export type StrategyRow = {
  id: string;
  name: string;
  market: string;
  instrument: string;
  timeframe: string;
  stage: string;
  account: string;
  hypothesis: string;
  mechanism: string;
  rules: string;
  falsify: string;
  notes: string;
  backtest: DeskMetrics;
  forward: DeskMetrics;
  validation: Validation;
  hasTrades: boolean;
  tradeCount: number;
  daysPerYear: number;
  updatedAt: Date;
};

const listSelect = {
  id: true, name: true, market: true, instrument: true, timeframe: true, stage: true, account: true,
  hypothesis: true, mechanism: true, rules: true, falsify: true, notes: true,
  backtest: true, forward: true, validation: true, updatedAt: true, tradesCsv: true, daysPerYear: true,
  _count: { select: { trades: true } },
} as const;

type Raw = { [K in keyof typeof listSelect]: unknown };

function toRow(r: Raw): StrategyRow {
  const { tradesCsv, _count, ...rest } = r as Raw & { tradesCsv: string | null; _count: { trades: number } };
  return {
    ...(rest as unknown as Omit<StrategyRow, "hasTrades">),
    backtest: (r.backtest ?? {}) as DeskMetrics,
    forward: (r.forward ?? {}) as DeskMetrics,
    validation: (r.validation ?? {}) as Validation,
    hasTrades: _count.trades > 0 || !!tradesCsv,
    tradeCount: _count.trades,
  };
}

export const listStrategies = cache(async (): Promise<StrategyRow[]> => {
  const userId = await requireUserId();
  const rows = await db.strategy.findMany({ where: { userId }, select: listSelect, orderBy: { updatedAt: "desc" } });
  return rows.map(toRow);
});

export async function getStrategy(id: string) {
  const userId = await requireUserId();
  const s = await db.strategy.findFirst({
    where: { id, userId },
    select: { ...listSelect, ledger: { orderBy: { createdAt: "asc" } } },
  });
  if (!s) return null;
  return { ...toRow(s), ledger: s.ledger };
}

export const getGates = cache(async (): Promise<GateThresholds> => {
  const userId = await requireUserId();
  const s = await db.settings.findUnique({ where: { userId } });
  return s ? (s.gates as GateThresholds) : DEFAULT_GATES;
});

export async function listRuleSets() {
  const userId = await requireUserId();
  return db.ruleSet.findMany({ where: { userId }, orderBy: { name: "asc" } });
}

export async function listDeskSources() {
  const userId = await requireUserId();
  return db.strategy.findMany({
    where: { userId, OR: [{ trades: { some: {} } }, { tradesCsv: { not: null } }] },
    select: { id: true, name: true, market: true, stage: true, instrument: true, daysPerYear: true, validation: true,
      forwardSnapshot: { select: { source: true, mode: true, count: true, updatedAt: true } } },
    orderBy: { name: "asc" },
  });
}

export async function listTradeSources() {
  const userId = await requireUserId();
  return db.strategy.findMany({
    where: { userId, OR: [{ trades: { some: {} } }, { tradesCsv: { not: null } }] },
    select: { id: true, name: true, market: true },
    orderBy: { name: "asc" },
  });
}

export async function recentFundedRuns() {
  const userId = await requireUserId();
  return db.fundedRun.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, label: true, createdAt: true, result: true },
  });
}

export async function getSearchRun(id: string) {
  const userId = await requireUserId();
  return db.searchRun.findFirst({ where: { id, userId } });
}

const rulesOf = (run: { summary: unknown; dataset: unknown }) => {
  const p = editPlan(run);
  return p ? ruleLine(p) : null;
};

/** Computers running the connector, and the stored tests that could be run on them. */
export async function listPlatforms() {
  const userId = await requireUserId();
  const rows = await db.platformRunner.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  if (!rows.length) return { runners: [], choices: [] };
  const runs = await db.searchRun.findMany({
    where: { userId, deletedAt: null, OR: ["cme", "cbot", "nymex", "comex"].map((m) => ({ dataset: { path: ["request", "market"], equals: m } })) },
    orderBy: { createdAt: "desc" },
    take: 40,
  });
  const choices = runs.flatMap((run) =>
    Array.from({ length: Math.min(versions(run), 10) }, (_, i) => {
      const got = strategyFromRun(run, i + 1);
      return got.ok ? [{ runId: run.id, version: i + 1, label: `${run.createdAt.toISOString().slice(0, 10)} ${got.label}` }] : [];
    }).flat(),
  );
  const runners = rows.map((r) => ({
    id: r.id, name: r.name, platform: r.platform, account: r.account, instrument: r.instrument, label: r.label, running: r.running,
    connected: connected(r.seenAt), seen: r.seenAt ? r.seenAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : null,
    status: r.status as Status,
  }));
  return { runners, choices: choices.slice(0, 100) };
}

/** The newest run whose numbers this strategy carries. */
export async function getStrategyRun(strategyId: string) {
  const userId = await requireUserId();
  return db.searchRun.findFirst({ where: { userId, strategyId, deletedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true } });
}

export const RUNS_PAGE = 25;

/** Stored runs, newest first. Page numbers start at 1. Deleted ones have a list of their own. */
export async function listSearchRuns(page: number, deleted = false, find = "") {
  const userId = await requireUserId();
  const words = find.trim().split(/\s+/).filter(Boolean).slice(0, 6);
  const where = { userId, deletedAt: deleted ? { not: null } : null, AND: words.map((w) => ({ label: { contains: w, mode: "insensitive" as const } })) };
  const [total, rows, removed] = await Promise.all([
    db.searchRun.count({ where }),
    db.searchRun.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * RUNS_PAGE, take: RUNS_PAGE,
      // summary can be large; only the list needs label, size and who ran it.
      select: { id: true, label: true, combinations: true, createdAt: true, summary: true, dataset: true, strategy: { select: { id: true, name: true } } },
    }),
    db.searchRun.count({ where: { userId, deletedAt: { not: null } } }),
  ]);
  return { total, removed, rows: rows.map(({ summary, dataset, ...r }) => ({ ...r, title: runTitle(r.label), rules: rulesOf({ summary, dataset }), via: (summary as { via?: string } | null)?.via ?? "unknown", outcome: verdict(summary), glance: glance(summary) })) };
}

/** Runs that went through the six checks, newest first, for the Robustness page's picker. */
export async function listCheckedRuns() {
  const userId = await requireUserId();
  const rows = await db.searchRun.findMany({
    where: { userId, deletedAt: null, summary: { path: ["kind"], equals: "checks" } },
    orderBy: { createdAt: "desc" }, take: 30, select: { id: true, label: true, createdAt: true },
  });
  return rows.map((r) => ({ id: r.id, title: runTitle(r.label), at: r.createdAt.toISOString().slice(0, 10) }));
}

/** What the Desk reads from the last week's runs: counts of each step passed, and the runs that wait on a choice. Summaries are read here and not sent on. */
export async function weekOfRuns(now = Date.now()) {
  const userId = await requireUserId();
  const rows = await db.searchRun.findMany({
    where: { userId, deletedAt: null, createdAt: { gte: new Date(now - 7 * 86_400_000) } },
    orderBy: { createdAt: "desc" }, take: 200, select: { id: true, label: true, combinations: true, createdAt: true, summary: true },
  });
  type Step = { key: string; status: string };
  const steps = (s: unknown) => ((s as { kind?: string; steps?: Step[] } | null)?.kind === "checks" ? ((s as { steps: Step[] }).steps ?? []) : null);
  const checked = rows.map((r) => ({ r, s: steps(r.summary) })).filter((x): x is { r: typeof rows[number]; s: Step[] } => x.s !== null && x.s.length > 0);
  const pass = (s: Step[], k: string) => s.find((t) => t.key === k)?.status === "pass";
  const ready = (s: Step[]) => s.at(-1)?.status === "not_run" && s.slice(0, -1).every((t) => t.status !== "not_run");
  const stopped = (s: Step[]) => s.some((t) => t.status === "fail") && !ready(s) && s.at(-1)?.status === "not_run";
  return {
    runs: rows.length,
    combinations: rows.reduce((a, r) => a + (r.combinations || 0), 0),
    checked: checked.length,
    backtest: checked.filter((x) => pass(x.s, "backtest")).length,
    five: checked.filter((x) => x.s.slice(0, -1).every((t) => t.status === "pass")).length,
    exam: checked.filter((x) => pass(x.s, "held_back")).length,
    examWaiting: checked.filter((x) => ready(x.s)).map((x) => ({ id: x.r.id, title: runTitle(x.r.label), at: x.r.createdAt })),
    stoppedRuns: checked.filter((x) => stopped(x.s)).map((x) => ({ id: x.r.id, title: runTitle(x.r.label), at: x.r.createdAt, step: x.s.find((t) => t.status === "fail")!.key })),
  };
}
