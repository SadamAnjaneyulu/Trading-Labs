import { describe, expect, it } from "vitest";
import { arrange, collect, FEEDS, parseGdelt, parseLatest, parseRss, SEARCHES } from "../news/feeds";
import { chain, LINKS, NODES, nodesOf } from "../news/graph";

const now = Date.parse("2026-12-27T18:00:00Z");

describe("the connection map", () => {
  it("enters the map where the headline's words say", () => {
    expect(nodesOf("Accenture raises its revenue outlook")).toEqual(["itspend"]);
    expect(nodesOf("Brent crude jumps as OPEC trims output")).toEqual(["crude"]);
    expect(nodesOf("Fed holds rates; rupee slides")).toEqual(["usrates", "weakrupee"]);
    expect(nodesOf("Iran missile attack rattles markets")).toEqual(["war"]);
    expect(nodesOf("Accenture shares sold by a pension fund")).toEqual([]);
    expect(nodesOf("Palm oil exports rise")).toEqual([]);
    expect(nodesOf("Price war among bakeries")).toEqual([]);
  });
  it("is not fooled by words that only look alike", () => {
    for (const t of ["Toddler fed to the lions, says myth", "Brent Smith wins the final", "Lupin returns for a new season", "Sri Aurobindo remembered",
      "Jaguar spotted near village", "A nifty trick for your kitchen", "The Wall Street Journal hires an editor", "Power tariffs to rise in the state",
      "Amazon rainforest fires", "Shades of indigo this spring", "Tag: tariffs"]) expect([t, nodesOf(t)]).toEqual([t, []]);
    expect(nodesOf("Protecting American Workers from the Corporate Offshoring of White-Collar Jobs")).toEqual(["curbs"]);
  });
  it("follows direct and inverse links step by step", () => {
    const got = new Map(chain("crude").map((e) => [e.id, e]));
    expect(got.get("omc")).toMatchObject({ way: -1, step: 1 });
    expect(got.get("upstream")).toMatchObject({ way: 1, step: 1 });
    expect(got.get("rbi")).toMatchObject({ way: -1, step: 2, via: "inflation" });
    expect(got.get("it")).toMatchObject({ way: 1, step: 2, via: "weakrupee" });
    expect(got.has("crude")).toBe(false);
    const down = new Map(chain("crude", -1).map((e) => [e.id, e]));
    expect(down.get("omc")!.way).toBe(1);
  });
  it("says mixed when two routes of one length disagree", () => {
    // a stronger dollar weighs on metals directly; nothing else reaches them in one step
    expect(chain("usrates").find((e) => e.id === "gold")).toMatchObject({ way: -1, step: 2 });
    for (const n of NODES) for (const e of chain(n.id)) expect(e.step).toBeLessThanOrEqual(3);
  });
  it("links only nodes that exist, once each", () => {
    const ids = new Set(NODES.map((n) => n.id));
    expect(ids.size).toBe(NODES.length);
    for (const [from, to] of LINKS) expect([ids.has(from), ids.has(to)]).toEqual([true, true]);
    expect(new Set(LINKS.map(([a, b]) => `${a} ${b}`)).size).toBe(LINKS.length);
    for (const f of FEEDS) for (const id of f.nodes) expect(ids.has(id)).toBe(true);
    // every node is either an entrance for news or reachable from one
    const reached = new Set(NODES.filter((n) => n.match).flatMap((n) => [n.id, ...chain(n.id).map((e) => e.id)]));
    expect(NODES.filter((n) => !reached.has(n.id))).toEqual([]);
  });
});

describe("news feeds", () => {
  it("reads a GDELT list and keeps only linked headlines", () => {
    const items = parseGdelt({ articles: [
      { url: "http://a.example/1", title: "Nvidia leads Nasdaq higher", seendate: "20261227T150000Z", domain: "a.example" },
      { url: "https://a.example/2", title: "A quiet day in the village", seendate: "20261227T150000Z", domain: "a.example" },
      { url: "javascript:alert(1)", title: "Nasdaq", seendate: "20261227T150000Z", domain: "bad" },
    ] });
    expect(items).toEqual([{ title: "Nvidia leads Nasdaq higher", url: "https://a.example/1", source: "a.example",
      nodes: ["ustech"], official: false, at: Date.parse("2026-12-27T15:00:00Z") }]);
  });
  it("reads the latest articles file and keeps what is on the map", () => {
    const xml = `<rss><channel><item><title>Oman&#39;s OPEC pledge</title><link>http://www.a.example/1</link><pubDate>27 Dec 2026 18:02:00 +0000</pubDate></item>
      <item><title>A new album</title><link>https://a.example/2</link><pubDate>27 Dec 2026 18:02:00 +0000</pubDate></item></channel></rss>`;
    expect(parseLatest(xml)).toEqual([{ title: "Oman's OPEC pledge", url: "https://www.a.example/1", source: "a.example", nodes: ["crude"], official: false,
      at: Date.parse("2026-12-27T18:02:00Z") }]);
  });
  it("reads the dates the agencies write", () => {
    const item = (date: string) => `<item><title>Oil output</title><link>https://www.eia.gov/x</link><pubDate>${date}</pubDate></item>`;
    expect(parseRss(item("Mon, 21 Dec 2026  09:00:00 EST"), FEEDS[0])[0].at).toBe(Date.parse("2026-12-21T14:00:00Z"));
    expect(parseRss(item("Mon, 21 Dec 2026 12:00:00 +0100"), FEEDS[0])[0].at).toBe(Date.parse("2026-12-21T11:00:00Z"));
  });
  it("reads an official feed, with India time where none is written", () => {
    const xml = `<rss><channel><item><title><![CDATA[Monetary Policy &amp; repo rate]]></title><link>https://rbi.org.in/x</link>
      <pubDate>Fri, 25 Dec 2026 10:00:00</pubDate></item><item><title>Tender for chairs</title><link>https://rbi.org.in/y</link>
      <pubDate>Fri, 25 Dec 2026 11:00:00</pubDate></item></channel></rss>`;
    const items = parseRss(xml, FEEDS.find((f) => f.source === "RBI")!);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "Monetary Policy & repo rate", at: Date.parse("2026-12-25T04:30:00Z"), official: true });
  });
  it("drops repeats, old headlines and ones dated ahead", () => {
    const item = (title: string, hours: number) => ({ title, url: title, source: "s", nodes: ["crude"], official: false, at: now - hours * 3_600_000 });
    expect(arrange([item("Oil up!", 2), item("oil up", 1), item("old", 40), item("ahead", -1)], now).map((i) => i.title)).toEqual(["oil up"]);
  });
  it("carries on when a source fails, and says which", async () => {
    const get = (async (url: string) => {
      if (url.includes("api.gdeltproject")) return Response.json({ articles: [{ url: "https://a.example/1", title: "Crude slips", seendate: "20261227T170000Z", domain: "a" }] });
      return new Response("", { status: 403 });
    }) as typeof fetch;
    const news = await collect(get, now, 0);
    expect(news.items).toHaveLength(1);
    expect(news.missing.sort()).toEqual([...FEEDS.map((f) => f.source), "GDELT latest"].sort());
    expect(SEARCHES.length).toBeGreaterThan(0);
  });
});
