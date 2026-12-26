import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: { rulePage: {} as any, ruleReading: {} as any } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: h.db }));
import { checkRulePages } from "@/lib/propFirms/watch";

const HOURS = "https://help.earn2trade.com/en/articles/3224526-are-there-any-restrictions-on-when-i-can-trade-in-my-evaluation-account";
const LIVE = "https://www.topstep.com/live-funded-account-rules";
const RULES = "https://help.earn2trade.com/en/articles/5941958";

let rows: Map<string, any>, pages: Record<string, string>;
beforeEach(() => {
  rows = new Map(); pages = {};
  h.db.rulePage = {
    findUnique: async ({ where }: any) => rows.get(where.url) ?? null,
    upsert: async ({ where, create, update }: any) => { rows.set(where.url, rows.has(where.url) ? { ...rows.get(where.url), ...update } : { ...create }); },
  };
  h.db.ruleReading = { findMany: async () => [], upsert: async () => {}, delete: async () => {} };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (pages[url] ? new Response(pages[url]) : new Response("", { status: 403 }))));
});
const day = (n: number) => new Date(Date.UTC(2027, 0, n));

describe("the daily check on closing-time pages", () => {
  it("reads a page that holds only clock times, and flags a new closing time", async () => {
    pages[HOURS] = "<p>Trading opens at 5pm CT. Close all by 3:50 PM CT. Reopens 5 p.m.</p>";
    await checkRulePages(day(1));
    expect(rows.get(HOURS)).toMatchObject({ numbers: ["3:50pm", "5pm", "5pm"] });
    pages[HOURS] = "<p>Trading opens at 5pm CT. Close all by 3:10 PM CT. Reopens 5 p.m.</p>";
    await checkRulePages(day(2));
    expect(rows.get(HOURS)).toMatchObject({ added: ["3:10pm"], removed: ["3:50pm"], changedAt: day(2) });
  });

  it("does not call times new on a page that was stored before times were collected", async () => {
    rows.set(LIVE, { url: LIVE, numbers: ["$100", "$200", "90%"], checkedAt: day(1), readAt: day(1), error: null });
    pages[LIVE] = "<p>$100 and $200, you keep 90%. Flat by 3:10 PM CT.</p>";
    await checkRulePages(day(2));
    expect(rows.get(LIVE).numbers).toContain("3:10pm");
    expect(rows.get(LIVE).changedAt).toBeUndefined();
  });

  it("leaves clock times out of every other page", async () => {
    pages[RULES] = "<p>$100, $200, 90%. Updated 4:15 PM.</p>";
    await checkRulePages(day(1));
    expect(rows.get(RULES).numbers).toEqual(["$100", "$200", "90%"]);
  });
});
