import { describe, expect, it } from "vitest";
import { arrange, collect, FEEDS, parseGdelt, parseRss, SEARCHES } from "../news/feeds";
import { THEMES, themesOf } from "../news/links";

const now = Date.parse("2026-12-27T18:00:00Z");

describe("news links", () => {
  it("connects a headline to what it can move", () => {
    expect(themesOf("Accenture raises its revenue outlook")).toEqual(["it"]);
    expect(themesOf("Brent crude jumps as OPEC trims output")).toEqual(["oil"]);
    expect(themesOf("Fed holds rates; rupee slides")).toEqual(["usrates", "rupee"]);
    expect(themesOf("Iran missile attack rattles markets")).toEqual(["war"]);
  });
  it("leaves out share tips and words that only look alike", () => {
    expect(themesOf("Accenture shares sold by a pension fund")).toEqual([]);
    expect(themesOf("Palm oil exports rise")).toEqual([]);
    expect(themesOf("Price war among bakeries")).toEqual([]);
    expect(themesOf("She wins a gold medal")).toEqual([]);
  });
  it("names every theme once", () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    for (const f of FEEDS) for (const id of f.themes) expect(THEMES.map((t) => t.id)).toContain(id);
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
      themes: ["ustech"], official: false, at: Date.parse("2026-12-27T15:00:00Z") }]);
  });
  it("reads an official feed, with India time where none is written", () => {
    const xml = `<rss><channel><item><title><![CDATA[Monetary Policy &amp; repo rate]]></title><link>https://rbi.org.in/x</link>
      <pubDate>Fri, 25 Dec 2026 10:00:00</pubDate></item><item><title>Tender for chairs</title><link>https://rbi.org.in/y</link>
      <pubDate>Fri, 25 Dec 2026 11:00:00</pubDate></item></channel></rss>`;
    const items = parseRss(xml, FEEDS[1]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "Monetary Policy & repo rate", at: Date.parse("2026-12-25T04:30:00Z"), official: true });
  });
  it("drops repeats, old headlines and ones dated ahead", () => {
    const item = (title: string, hours: number) => ({ title, url: title, source: "s", themes: ["oil"], official: false, at: now - hours * 3_600_000 });
    expect(arrange([item("Oil up!", 2), item("oil up", 1), item("old", 40), item("ahead", -1)], now).map((i) => i.title)).toEqual(["oil up"]);
  });
  it("carries on when a source fails, and says which", async () => {
    const get = (async (url: string) => {
      if (url.includes("gdeltproject")) return Response.json({ articles: [{ url: "https://a.example/1", title: "Crude slips", seendate: "20261227T170000Z", domain: "a" }] });
      return new Response("", { status: 403 });
    }) as typeof fetch;
    const news = await collect(get, now, 0);
    expect(news.items).toHaveLength(1);
    expect(news.missing.sort()).toEqual(FEEDS.map((f) => f.source).sort());
    expect(SEARCHES.length).toBeGreaterThan(0);
  });
});
