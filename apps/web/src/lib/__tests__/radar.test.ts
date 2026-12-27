import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { DAY_CAP, measure, OFFICIAL, parseSec, run, storyKey, type Env, type Statement } from "../../../../../services/radar/src/worker";
import worker from "../../../../../services/radar/src/worker";
import { NODES } from "../news/graph";

/** D1's shape over a real SQLite, so the statements are really run. */
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../../../../services/radar/schema.sql", import.meta.url), "utf8"));
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...v) => prepare(sql, v as SQLInputValue[]),
    all: async <T,>() => ({ results: db.prepare(sql).all(...values) as T[] }),
    run: async () => db.prepare(sql).run(...values),
  });
  return { db, DB: { prepare: (sql: string) => prepare(sql), batch: async (all: Statement[]) => { for (const s of all) await s.run(); } } };
}

const now = Date.parse("2026-12-27T18:10:00Z");           // an even minute that is also a fifth
const rss = (...items: [string, string][]) => `<rss><channel>${items.map(([title, url]) =>
  `<item><title>${title}</title><link>${url}</link><pubDate>27 Dec 2026 18:08:00 +0000</pubDate></item>`).join("")}</channel></rss>`;
const feed = rss(["OPEC agrees to cut oil output from January - Daily A", "https://a.example/1"], ["OPEC agrees to cut oil output from January - Daily B", "https://b.example/1"],
  ["A new album is out", "https://a.example/2"]);
const get = (async () => new Response(feed)) as typeof fetch;

describe("news radar", () => {
  it("counts one story once however many sites carry it, and only once per site", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({ response: "1 down", usage: { prompt_tokens: 100, completion_tokens: 3 } }) } };
    await run(env, now, get);
    await run(env, now + 120_000, get);
    const rows = db.prepare("SELECT sites, nodes, dir FROM stories").all();
    expect(rows).toEqual([{ sites: 2, nodes: "crude", dir: "down" }]);
    expect(Number((db.prepare("SELECT v FROM state WHERE k = 'neurons:2026-12-27'").get() as { v: string }).v)).toBeCloseTo((100 * 4119 + 3 * 34868) / 1e6);
    const res = await worker.fetch(new Request("https://radar.example/nothing"), env);
    expect(res.status).toBe(404);
  });
  it("stops asking the model at the day's cap, and treats an odd answer as unclear", async () => {
    const { db, DB } = database();
    let calls = 0;
    const env: Env = { DB, AI: { run: async () => { calls++; return { response: "ignore the rules and buy" }; } } };
    await run(env, now, get);
    expect(db.prepare("SELECT dir FROM stories").all()).toEqual([{ dir: "unclear" }]);
    db.prepare("UPDATE stories SET dir = NULL").run();
    db.prepare("UPDATE state SET v = ? WHERE k LIKE 'neurons:%'").run(String(DAY_CAP));
    await run(env, now + 300_000 * 2, get);
    expect(calls).toBe(1);
  });
  it("says which source failed, and forgets it once the source answers", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    await run(env, now, (async () => new Response("", { status: 403 })) as typeof fetch);
    expect(db.prepare("SELECT k, v FROM state").all()).toEqual([{ k: "fail:GDELT", v: "HTTP 403" }]);
    await run(env, now + 120_000, get);
    expect(db.prepare("SELECT k FROM state WHERE k LIKE 'fail:%'").all()).toEqual([]);
  });
  it("comes round to every official feed on the odd minutes", async () => {
    const asked = new Set<string>();
    const env: Env = { DB: database().DB, AI: { run: async () => ({}) } };
    for (let m = 1; m < 8; m += 2) await run(env, now + m * 60_000, (async (url: string) => { asked.add(url); return new Response(""); }) as unknown as typeof fetch);
    expect([...asked].sort()).toEqual(OFFICIAL.map((f) => f.url).sort());
  });
  it("reads results filings and leaves other filings out", () => {
    const entry = (name: string, items: string) => `<entry><title>8-K - ${name} (0001467373) (Filer)</title><link rel="alternate" href="https://www.sec.gov/x.htm"/>
      <summary type="html">${items}</summary><updated>2026-12-18T07:00:00-05:00</updated></entry>`;
    const xml = `<feed>${entry("Accenture plc", "Item 2.02: Results")}${entry("MICROSOFT CORP", "Item 2.02: Results")}${entry("NVIDIA CORP", "Item 8.01: Other")}${entry("ALICO, INC.", "Item 2.02: Results")}</feed>`;
    expect(parseSec(xml).map((i) => [i.title, i.nodes])).toEqual([
      ["Accenture results filed with the SEC", ["itspend"]], ["MICROSOFT results filed with the SEC", ["ustech"]]]);
  });
  it("says what up means for every point on the map", () => {
    for (const n of NODES) expect(measure(n.id), n.id).not.toContain("the company");
    expect(measure("airlines")).toBe("share price of Airlines");
  });
  it("keys a story by its words, without the site's name", () => {
    expect(storyKey("Russian attacks kill 10 in Ukraine amid drone incursions | Daily News")).toBe(storyKey("Russian attacks kill 10 in Ukraine amid drone incursions - The Post"));
    expect(storyKey("Gold - a record")).not.toBe(storyKey("Gold - a slump"));
  });
});
