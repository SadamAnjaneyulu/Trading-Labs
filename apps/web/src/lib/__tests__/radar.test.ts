import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ALL, DAY_CAP, measure, parseSec, run, storyKey, type Env, type Statement } from "../../../../../services/radar/src/worker";
import worker from "../../../../../services/radar/src/worker";
import { NODES } from "../news/graph";
import { fromRadar } from "../news/radar";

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
/** Answers the feeds, and says the article list has nothing new, so any minute reads its two feeds. */
const feeds = (body: (url: string) => string) => (async (url: string) =>
  url.includes("gdelt") ? new Response(null, { status: 304 }) : new Response(body(url))) as unknown as typeof fetch;
/** A minute, after `now`, when the rotation reaches this source. */
const turn = (source: string) => now - (now % (60_000 * ALL.length)) + Math.floor(ALL.findIndex((f) => f.source === source) / 2) * 60_000;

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
  it("does not read the article list again until it has changed", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    const asked: (string | undefined)[] = [];
    const same = (async (url: string, init?: RequestInit) => {
      if (!url.includes("gdelt")) return new Response("", { status: 403 });
      asked.push((init?.headers as Record<string, string>)["If-Modified-Since"]);
      return new Response(feed, { headers: { "Last-Modified": "Sun, 27 Dec 2026 18:08:07 GMT" } });
    }) as unknown as typeof fetch;
    await run(env, now, same);
    db.exec("DELETE FROM stories");
    await run(env, now + 120_000, same);
    await run(env, now + 240_000, (async () => new Response(null, { status: 304 })) as typeof fetch);
    expect(asked).toEqual([undefined, "Sun, 27 Dec 2026 18:08:07 GMT"]);
    expect(db.prepare("SELECT * FROM stories").all()).toEqual([]);
    expect(db.prepare("SELECT k FROM state WHERE k = 'fail:GDELT'").all()).toEqual([]);
  });
  it("says which source failed, and forgets it once the source answers", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    await run(env, now, (async () => new Response("", { status: 403 })) as typeof fetch);
    expect(db.prepare("SELECT v FROM state WHERE k = 'fail:GDELT'").all()).toEqual([{ v: "HTTP 403" }]);
    await run(env, now + 120_000, get);
    expect(db.prepare("SELECT k FROM state WHERE k = 'fail:GDELT'").all()).toEqual([]);
  });
  it("marks a personal-use source, and takes a public link once a public source carries the story", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    const one = (url: string) => rss(["Infosys wins a large deal from a European bank", url]);
    const answer = (only: string, body: string) => feeds((url) => url.includes(only) ? body : rss());
    const served = async () => (await (await worker.fetch(new Request("https://radar.example/news"), env)).json() as { items: { url: string }[] }).items;
    const real = Date.now;
    Date.now = () => now;
    try {
      await run(env, turn("livemint.com"), answer("livemint", one("https://livemint.example/1")));
      expect(db.prepare("SELECT source, private, official FROM stories").all()).toEqual([{ source: "livemint.com", private: 1, official: 0 }]);
      expect((await served()).map((i) => i.url)).toEqual(["https://livemint.example/1"]);
      await run(env, turn("fxstreet.com"), answer("fxstreet", one("https://fx.example/1")));
      expect((await served()).map((i) => i.url)).toEqual(["https://fx.example/1"]);
    } finally { Date.now = real; }
  });
  it("is read by the site, which drops what the panel could not show safely", async () => {
    const answer = (body: unknown) => (async (url: string) => (expect(url).toBe("https://radar.example/news"), Response.json(body))) as unknown as typeof fetch;
    const item = { title: "Oil rises", url: "https://a.example/1", source: "a.example", at: now, nodes: ["crude", "nothing"], official: false, sites: 3, dir: "up" };
    const news = await fromRadar("https://radar.example/", answer({ items: [item, { ...item, url: "javascript:alert(1)" }, { ...item, nodes: ["nothing"] }], missing: ["SEC"], at: now }));
    expect(news).toEqual({ items: [{ ...item, nodes: ["crude"] }], missing: ["SEC"], at: now });
    await expect(fromRadar("https://radar.example", answer({ items: [] }))).rejects.toThrow("nothing to show");
    await expect(fromRadar("https://radar.example", answer({ items: [{ ...item, at: now - 3 * 3_600_000 }], at: now }))).rejects.toThrow("stopped");
  });
  it("names an NSE results filing, in India time, and reports a page that is not a feed", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    const nse = `<rss><channel><item><title>Infosys Limited</title><link>https://www.nseindia.com/x</link><pubDate>27-Dec-2026 23:00:00</pubDate></item></channel></rss>`;
    await run(env, turn("NSE"), feeds((url) => url.includes("nseindia") ? nse : "<html>denied</html>"));
    expect(db.prepare("SELECT title, at, private, official FROM stories").all()).toEqual([
      { title: "Infosys Limited files results with NSE", at: Date.parse("2026-12-27T17:30:00Z"), private: 1, official: 1 }]);
    expect(db.prepare("SELECT v FROM state WHERE k LIKE 'fail:%' LIMIT 1").all()).toEqual([{ v: "not a feed" }]);
  });
  it("reads SEBI's dates and keeps only its market rules", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    const item = (title: string) => `<item><title>${title}</title><link>https://sebi.example/${title.length}</link><pubDate>24 Dec, 2026 +0530</pubDate></item>`;
    const xml = `<rss><channel>${item("Circular on lot size of index derivative contracts")}${item("Completion of a recovery certificate")}</channel></rss>`;
    await run(env, turn("SEBI"), feeds((url) => url.includes("sebi") ? xml : ""));
    expect(db.prepare("SELECT title, at, private, official FROM stories").all()).toEqual([
      { title: "Circular on lot size of index derivative contracts", at: Date.parse("2026-12-23T18:30:00Z"), private: 0, official: 1 }]);
  });
  it("comes round to every feed, two a minute", async () => {
    const asked: string[] = [];
    const env: Env = { DB: database().DB, AI: { run: async () => ({}) } };
    for (let m = 0; m < ALL.length / 2; m++) await run(env, now + m * 60_000, feeds((url) => { asked.push(url); return ""; }));
    expect(asked.sort()).toEqual(ALL.map((f) => f.url).sort());
  });
  it("stores a feed again only when its links have changed", async () => {
    const { db, DB } = database();
    const env: Env = { DB, AI: { run: async () => ({}) } };
    let body = rss(["Infosys wins a large deal from a European bank", "https://a.example/1"]);
    const read = () => run(env, turn("livemint.com"), feeds((url) => url.includes("livemint") ? body : ""));
    await read();
    db.exec("DELETE FROM stories");
    await read();
    expect(db.prepare("SELECT * FROM stories").all()).toEqual([]);
    body = rss(["TCS wins a large deal from a European bank", "https://a.example/2"]);
    await read();
    expect(db.prepare("SELECT title FROM stories").all()).toEqual([{ title: "TCS wins a large deal from a European bank" }]);
  });
  it("reads no feed in the minute it reads a new article list", async () => {
    const asked: string[] = [];
    const env: Env = { DB: database().DB, AI: { run: async () => ({}) } };
    await run(env, now, (async (url: string) => { asked.push(url); return new Response(feed); }) as unknown as typeof fetch);
    expect(asked).toHaveLength(1);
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
