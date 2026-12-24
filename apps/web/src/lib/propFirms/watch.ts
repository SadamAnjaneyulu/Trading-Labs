import "server-only";
import { db } from "@/lib/db";
import { CHECKED, FIRMS } from "./catalog";
import { difference, pageNumbers } from "./pageNumbers";

/**
 * Reads each firm's rule pages and notes when the numbers on them change. It never edits a rule: a changed
 * page is flagged on the site until catalog.ts is reviewed and its CHECKED date moves past the change.
 */
const RECHECK_MS = 12 * 3600_000;
const FEWEST = 3; // a page with fewer numbers than this is a block page or an empty shell, not the rules

async function read(url: string): Promise<{ numbers: string[] } | { error: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "rule-page-check", accept: "text/html" } });
    if (!res.ok) return { error: `The site answered ${res.status}` };
    const numbers = pageNumbers((await res.text()).slice(0, 3_000_000));
    return numbers.length < FEWEST ? { error: "No rule numbers could be read from the page" } : { numbers };
  } catch {
    return { error: "The page could not be reached" };
  }
}

async function checkOne(url: string, now: Date) {
  const before = await db.rulePage.findUnique({ where: { url } });
  if (before && now.getTime() - before.checkedAt.getTime() < RECHECK_MS) return;
  const got = await read(url);
  if ("error" in got) {
    await db.rulePage.upsert({ where: { url }, create: { url, numbers: [], checkedAt: now, error: got.error }, update: { checkedAt: now, error: got.error } });
    return;
  }
  const old = (before?.numbers ?? []) as string[];
  const added = old.length ? difference(got.numbers, old) : [];
  const removed = old.length ? difference(old, got.numbers) : [];
  const changed = added.length > 0 || removed.length > 0;
  await db.rulePage.upsert({
    where: { url },
    create: { url, numbers: got.numbers, checkedAt: now, readAt: now },
    update: { numbers: got.numbers, checkedAt: now, readAt: now, error: null, ...(changed ? { changedAt: now, added, removed } : {}) },
  });
}

/** Checks every firm's pages, a few at a time. Pages read in the last 12 hours are left alone. */
export async function checkRulePages(now = new Date()) {
  const urls = FIRMS.flatMap((f) => f.sources);
  for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map((u) => checkOne(u, now)));
}

export type RuleWatch = {
  firm: string; pages: number; read: number; lastRead: string | null;
  changed: { url: string; on: string; added: string[]; removed: string[] }[];
};

/** For the page: per firm, how many rule pages have been read and which changed since the rules were checked. */
export async function ruleWatch(): Promise<RuleWatch[]> {
  const rows = new Map((await db.rulePage.findMany()).map((r) => [r.url, r]));
  const reviewed = new Date(`${CHECKED}T23:59:59Z`);
  return FIRMS.map((f) => {
    const mine = f.sources.flatMap((u) => rows.get(u) ?? []);
    const reads = mine.flatMap((r) => (r.readAt ? [r.readAt.getTime()] : []));
    return {
      firm: f.id, pages: f.sources.length, read: mine.filter((r) => !r.error).length,
      lastRead: reads.length ? new Date(Math.max(...reads)).toISOString().slice(0, 10) : null,
      changed: mine.filter((r) => r.changedAt && r.changedAt > reviewed)
        .map((r) => ({ url: r.url, on: r.changedAt!.toISOString().slice(0, 10), added: (r.added ?? []) as string[], removed: (r.removed ?? []) as string[] })),
    };
  });
}
