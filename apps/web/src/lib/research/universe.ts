import "server-only";
import { db } from "@/lib/db";
import { INDIA_FEE_PCT } from "@/lib/baseCosts";
import { INDICES, parseFuture } from "@/lib/holdings";
import { bulkRunState, dispatchBulk } from "@/lib/bulk";
import { engine } from "@/lib/engine";
import { gridSize } from "./grid";
import { underlying } from "./underlying";
import type { UniverseHead, UniverseRow, UniverseView } from "./universeTypes";

export const UNIVERSE_LABEL = "All stocks: ";
const PAGE = 500;
const SLIPPAGE_PCT = 0.01;
/** Held back days of an all stocks test lock every NSE share under this one series name. */
export const ALL_SHARES_SERIES = "nse/*/";

export type UniverseRule = { bar_minutes: number; range_minutes: number; direction: "long" | "short" | "both"; target_r: number };
export const isShare = (a: { market: string; symbol: string }) => a.market.toLowerCase() === "nse" && !(a.symbol.toUpperCase() in INDICES) && !parseFuture(a.symbol.toUpperCase());

type BulkGrid = { ideas?: { market: string; symbol: string; params: Record<string, unknown> }[] } | null;

/** Combinations earlier bulk searches ran on NSE shares. */
async function bulkShareTries(userId: string): Promise<number> {
  const runs = await db.searchRun.findMany({ where: { userId, label: { startsWith: "Bulk: " } }, select: { grid: true, summary: true } });
  return runs
    .filter((r) => (r.summary as { status?: string } | null)?.status !== "failed_to_start")
    .flatMap((r) => (r.grid as BulkGrid)?.ideas ?? [])
    .filter(isShare)
    .reduce((n, i) => n + gridSize(i.params), 0);
}

type Summary = { kind?: string; status?: string; via?: string; opened?: boolean; rereads?: boolean; prior_trials?: number; head?: UniverseHead; error?: string };

const earlierRuns = (userId: string) =>
  db.searchRun.findMany({ where: { userId, label: { startsWith: UNIVERSE_LABEL }, NOT: { summary: { path: ["status"], equals: "failed_to_start" } } }, orderBy: { createdAt: "desc" }, select: { id: true, grid: true, summary: true, createdAt: true } });

export const universeTries = async (userId: string) => (await earlierRuns(userId)).length;

/** Field by field: the database does not keep the order of a stored object's keys. */
const sameRule = (stored: unknown, rule: UniverseRule) => (Object.keys(rule) as (keyof UniverseRule)[]).every((k) => (stored as Partial<UniverseRule> | null)?.[k] === rule[k]);

/** Starts the test on the bulk workflow, or returns the one already running with the same rule. */
export async function startUniverse(userId: string, via: string, rule: UniverseRule): Promise<{ id: string; prior: number; running: boolean }> {
  const before = await earlierRuns(userId);
  const same = before.find((r) => sameRule(r.grid, rule) && ["starting", "queued"].includes((r.summary as Summary).status ?? "") && Date.now() - r.createdAt.getTime() < 2 * 3600_000);
  if (same) return { id: same.id, prior: (same.summary as Summary).prior_trials ?? 0, running: true };

  const [tried, bulk, locks] = await Promise.all([
    db.searchRun.aggregate({ where: { userId, dataset: { path: ["market"], equals: "nse" }, NOT: { label: { startsWith: UNIVERSE_LABEL } } }, _sum: { combinations: true } }),
    bulkShareTries(userId),
    db.oosLock.findMany({ where: { userId, series: { startsWith: "nse/" } }, select: { series: true, oosStart: true } }),
  ]);
  const prior = before.length + (tried._sum.combinations ?? 0) + bulk;
  const perStock: Record<string, string> = {};
  let holdFrom: string | undefined;
  for (const l of locks) {
    const [market, raw] = l.series.split("/"), symbol = raw === "*" ? raw : underlying({ market, symbol: raw }).split("/")[1], day = l.oosStart.toISOString().slice(0, 10);
    if (symbol === "*") holdFrom = !holdFrom || day < holdFrom ? day : holdFrom;
    else if (!perStock[symbol] || day < perStock[symbol]) perStock[symbol] = day;
  }
  const row = await db.searchRun.create({
    data: {
      userId, label: `${UNIVERSE_LABEL}${rule.range_minutes} minute opening range breakout`, grid: rule, combinations: 1,
      dataset: { universe: "nse shares", timeframe: `${rule.bar_minutes}m` }, summary: { kind: "universe", status: "starting", via, prior_trials: prior },
    },
    select: { id: true },
  });
  const save = (status: string, error?: string) => db.searchRun.update({ where: { id: row.id }, data: { summary: { kind: "universe", status, via, prior_trials: prior, ...(error ? { error } : {}) } } });
  try {
    await dispatchBulk(row.id, {
      kind: "universe", run_id: row.id, ...rule, fee_pct: INDIA_FEE_PCT.intraday, slippage_pct: SLIPPAGE_PCT, oos_share: 0.3,
      intrabar: "stop_first", prior_trials: prior, locks: perStock, ...(holdFrom ? { hold_from: holdFrom } : {}),
    });
  } catch (e) {
    await save("failed_to_start", String((e as Error).message));
    throw e;
  }
  await save("queued");
  return { id: row.id, prior, running: false };
}

/** Whether an earlier test of one share or of all of them already showed any of these held back days. */
async function alreadyShown(userId: string, runId: string, first: string, last: string): Promise<boolean> {
  const looks = await db.oosLook.findMany({
    where: { userId, series: { startsWith: "nse/" }, oosFirst: { lte: new Date(`${last}T00:00:00Z`) }, oosLast: { gte: new Date(`${first}T00:00:00Z`) }, NOT: { label: `All stocks test ${runId}` } },
    select: { series: true },
  });
  return looks.some((l) => { const raw = l.series.split("/")[1], symbol = raw === "*" ? raw : underlying({ market: "nse", symbol: raw }).split("/")[1]; return symbol === "*" || isShare({ market: "nse", symbol }); });
}

type Result = { head: UniverseHead; rows: UniverseRow[] };

async function fetchResult(id: string): Promise<Result | null> {
  const first = await engine.bulkResult(id, 0, PAGE, "all");
  if (!first) return null;
  const { rows, rows_total, offset: _offset, ...head } = first as unknown as UniverseHead & { rows: UniverseRow[]; rows_total: number; offset: number };
  for (let offset = PAGE; offset < rows_total; offset += PAGE) {
    const next = await engine.bulkResult(id, offset, PAGE, "all");
    if (next) rows.push(...(next.rows as unknown as UniverseRow[]));
  }
  return { head, rows };
}

/** The same result without any held back number. What the model, the ledger and the page see until the user opens them. */
function inSampleOnly({ head, rows }: Result): Result {
  const closed = <T,>(x: T) => ({ ...x, out_of_sample: null });
  return { head: { ...head, closed: true, pooled: closed(head.pooled), sectors: head.sectors.map(closed), exit_reasons: {}, ambiguous_bars: 0 }, rows: rows.map(closed) };
}

/** The stored rows of a finished test, or where it has got to. A result found for the first time is saved and locks its held back days. */
export async function readUniverse(userId: string, run: { id: string; summary: unknown }): Promise<UniverseView> {
  const s = (run.summary ?? {}) as Summary;
  const view = { kind: "universe" as const, id: run.id, rereads: s.rereads };
  if (s.status === "failed_to_start") return { ...view, state: `It did not start: ${s.error ?? "GitHub refused it."}` };
  const full = await fetchResult(run.id);
  if (!full) {
    const gh = await bulkRunState(run.id).catch(() => null);
    if (gh?.status === "completed" && gh.conclusion !== "success") return { ...view, state: `It failed on GitHub (${gh.conclusion}).${gh.url ? ` Logs: ${gh.url}` : ""}` };
    return { ...view, state: gh ? `Running on GitHub (${gh.status.replaceAll("_", " ")}). It takes about 15 to 30 minutes.` : "Waiting for GitHub to start it." };
  }
  const result = s.opened ? full : inSampleOnly(full);
  if (s.status !== "done") {
    // Only if it is still not done: a slower read must not put back a closed result over one the user has since opened.
    await db.searchRun.updateMany({ where: { id: run.id, NOT: { summary: { path: ["status"], equals: "done" } } }, data: { summary: { ...s, status: "done", head: result.head } as object } });
    await db.oosLock.upsert({
      where: { userId_series: { userId, series: `${ALL_SHARES_SERIES}1m` } }, update: {},
      create: { userId, series: `${ALL_SHARES_SERIES}1m`, oosStart: new Date(`${full.head.cut}T00:00:00Z`), reason: "Held back by the all stocks test" },
    });
  }
  return { ...view, ...result };
}

/** Shows the held back results. Only the user's own click calls this: no agent, API or MCP tool does. */
export async function openHeldBack(userId: string, run: { id: string; summary: unknown }): Promise<void> {
  const s = (run.summary ?? {}) as Summary;
  if (s.opened) return;
  const full = s.status === "done" ? await fetchResult(run.id) : null;
  if (!full) throw new Error("The test has not finished yet.");
  const { cut, end } = full.head;
  const rereads = await alreadyShown(userId, run.id, cut, end);
  // The days shown, so a later test of any one share says they are no longer fresh. Logged before they are shown.
  await db.oosLook.create({ data: { userId, series: `${ALL_SHARES_SERIES}1m`, oosFirst: new Date(`${cut}T00:00:00Z`), oosLast: new Date(`${end}T00:00:00Z`), label: `All stocks test ${run.id}` } });
  await db.searchRun.update({ where: { id: run.id }, data: { summary: { ...s, opened: true, rereads, head: full.head } as object } });
}
