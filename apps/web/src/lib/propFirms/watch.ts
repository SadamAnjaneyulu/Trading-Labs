import "server-only";
import { db } from "@/lib/db";
import { ACCOUNTS, CHECKED, FIRMS, HOUR_PAGES } from "./catalog";
import { difference, isTime, pageNumbers } from "./pageNumbers";
import { catalogValue, type RuleValue } from "./overrides";
import { decide, readValue, tables, type Field, type Table } from "./reader";
import { SPECS } from "./specs";

/**
 * Reads each firm's rule pages. A rule the reader has proven it can find (specs.ts, reader.ts) is changed
 * on the site by itself when the firm changes it. Anything else that changes on a page is flagged until
 * catalog.ts is reviewed and its CHECKED date moves past the change.
 */
const RECHECK_MS = 12 * 3600_000;
const FEWEST = 3; // a page with fewer numbers than this is a block page or an empty shell, not the rules

async function read(url: string): Promise<{ numbers: string[]; html: string } | { error: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "rule-page-check", accept: "text/html" } });
    if (!res.ok) return { error: `The site answered ${res.status}` };
    const html = (await res.text()).slice(0, 3_000_000);
    const numbers = pageNumbers(html, HOUR_PAGES.has(url));
    return numbers.length < FEWEST ? { error: "No rule numbers could be read from the page" } : { numbers, html };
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
  // A page stored before its clock times were collected has nothing to compare them with.
  const comparable = old.some(isTime) ? got.numbers : got.numbers.filter((n) => !isTime(n));
  const added = old.length ? difference(comparable, old) : [];
  const removed = old.length ? difference(old, comparable) : [];
  const changed = added.length > 0 || removed.length > 0;
  await db.rulePage.upsert({
    where: { url },
    create: { url, numbers: got.numbers, checkedAt: now, readAt: now },
    update: { numbers: got.numbers, checkedAt: now, readAt: now, error: null, ...(changed ? { changedAt: now, added, removed } : {}) },
  });
  await follow(url, tables(got.html), now);
}

/** Every rule that can be read from this page: keep, confirm or change it. */
async function follow(url: string, found: Table[], now: Date) {
  const mine = SPECS.filter((s) => s.url === url);
  if (!mine.length) return;
  const rows = new Map((await db.ruleReading.findMany({ where: { url } })).map((r) => [r.key, r]));
  for (const spec of mine) {
    for (const a of ACCOUNTS.filter(spec.accounts)) {
      for (const [field, label] of Object.entries(spec.fields) as [Field, RegExp][]) {
        const catalog = catalogValue(a, field);
        if (catalog === null) continue;
        const key = `${a.id}:${field}`;
        const prev = rows.get(key) ?? null;
        const next = decide(field, prev, readValue(found, { size: a.rules.size, label, ...spec.where }, field), catalog, now);
        if (!next) {
          if (prev) await db.ruleReading.delete({ where: { key } });
          continue;
        }
        const data = { accountId: a.id, field, url, ...next, changedAt: next.changedAt ?? (next.value === prev?.value ? prev?.changedAt ?? null : null) };
        await db.ruleReading.upsert({ where: { key }, create: { key, ...data }, update: data });
      }
    }
  }
}

/** Every rule the check can follow, with the value that replaces the catalog's where the firm changed it. */
export async function ruleValues(): Promise<(RuleValue & { url: string })[]> {
  return (await db.ruleReading.findMany()).map((r) => ({
    accountId: r.accountId, field: r.field as Field, base: r.base, value: r.value, url: r.url,
    changedAt: r.changedAt?.toISOString().slice(0, 10) ?? null,
  }));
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
