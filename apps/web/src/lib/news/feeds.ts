/**
 * Live headlines from sources that may be shown to others with credit: GDELT (world and India news, about 15 minutes
 * behind) and the official feeds of the Fed, RBI, EIA and BEA. Only the headline, the publisher, the time and a link
 * are kept, and nothing is stored.
 */
import { themesOf } from "./links";

export type NewsItem = { title: string; url: string; source: string; at: number; themes: string[]; official: boolean };
export type News = { items: NewsItem[]; missing: string[]; at: number };

const GDELT = "https://api.gdeltproject.org/api/v2/doc/doc";
/** One search each. GDELT asks for at most one request every five seconds. */
export const SEARCHES = [
  '(accenture OR cognizant OR infosys OR nasdaq OR nvidia OR "federal reserve" OR "treasury yields" OR payrolls OR tariffs OR "H-1B")',
  '(opec OR "crude oil" OR brent OR "gold prices" OR "steel prices" OR copper OR "china stimulus" OR "bank of japan" OR bitcoin OR missile)',
  '(rupee OR "reserve bank of india" OR "foreign investors" OR "FII" OR sensex OR monsoon OR "india economy" OR "drug pricing" OR "jaguar land rover")',
];
export const FEEDS = [
  { source: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_monetary.xml", themes: ["usrates"] },
  { source: "RBI", url: "https://rbi.org.in/pressreleases_rss.xml", themes: ["rbi"], keep: /policy|repo|rate|liquidity|monetary|inflation|forex|reserves/i },
  { source: "EIA", url: "https://www.eia.gov/rss/todayinenergy.xml", themes: ["oil"], keep: /oil|crude|petroleum|gasoline|opec/i },
  { source: "BEA", url: "https://apps.bea.gov/rss/rss.xml", themes: ["usrates"] },
] as const;

/** Official feeds are slow to publish, so they are kept longer than news searches. */
export const NEWS_HOURS = 36, OFFICIAL_HOURS = 7 * 24, MOST = 80, GAP_MS = 5_500;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const plain = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, k: string) => k[0] === "#"
    ? String.fromCodePoint(Number(k[1].toLowerCase() === "x" ? `0${k.slice(1)}` : k.slice(1)) || 32) : ENTITIES[k.toLowerCase()] ?? all)
  .replace(/\s+/g, " ").trim();

/** A web link, made https. Anything else is dropped, so a feed cannot put a script link on the page. */
function link(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.protocol = "https:";
    return u.href;
  } catch { return null; }
}

export function parseGdelt(body: unknown): NewsItem[] {
  const list = (body as { articles?: unknown })?.articles;
  if (!Array.isArray(list)) return [];
  return list.flatMap((a: Record<string, unknown>) => {
    const seen = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(String(a?.seendate ?? ""));
    const title = plain(String(a?.title ?? "")), url = link(String(a?.url ?? ""));
    const themes = title && url && seen ? themesOf(title) : [];
    return themes.length ? [{ title, url: url!, source: String(a.domain ?? ""), themes, official: false,
      at: Date.parse(`${seen![1]}-${seen![2]}-${seen![3]}T${seen![4]}:${seen![5]}:${seen![6]}Z`) }] : [];
  });
}

export function parseRss(xml: string, feed: { source: string; themes: readonly string[]; keep?: RegExp }): NewsItem[] {
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)].flatMap(([item]) => {
    const tag = (name: string) => plain(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? "");
    const title = tag("title"), url = link(tag("link"));
    let date = tag("pubDate");
    // RBI writes India time with no zone.
    if (date && !/([+-]\d{2}:?\d{2}|GMT|UTC|UT|EST|EDT|Z)$/.test(date)) date += feed.source === "RBI" ? " +0530" : " GMT";
    const at = Date.parse(date);
    if (!title || !url || !Number.isFinite(at) || (feed.keep && !feed.keep.test(title))) return [];
    return [{ title, url, source: feed.source, at, official: true, themes: [...new Set([...feed.themes, ...themesOf(title)])] }];
  });
}

/** Newest first, one of each headline, nothing old or dated in the future. */
export function arrange(items: NewsItem[], now: number): NewsItem[] {
  const seen = new Set<string>();
  return items
    .filter((i) => i.at <= now + 600_000 && now - i.at <= (i.official ? OFFICIAL_HOURS : NEWS_HOURS) * 3_600_000)
    .sort((a, b) => b.at - a.at)
    .filter((i) => {
      const key = i.title.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 80);
      return !seen.has(key) && !!seen.add(key);
    })
    .slice(0, MOST);
}

const ask = (url: string, get: typeof fetch) => get(url, { headers: { "User-Agent": "TradingLabs-news" }, signal: AbortSignal.timeout(12_000), cache: "no-store" });

export async function collect(get: typeof fetch = fetch, now = Date.now(), gap = GAP_MS): Promise<News> {
  const missing: string[] = [];
  const official = FEEDS.map(async (feed) => {
    try {
      const res = await ask(feed.url, get);
      if (!res.ok) throw new Error(String(res.status));
      return parseRss(await res.text(), feed);
    } catch { missing.push(feed.source); return []; }
  });
  const searches = (async () => {
    const out: NewsItem[] = [];
    let failed = 0;
    for (const [n, search] of SEARCHES.entries()) {
      if (n) await new Promise((r) => setTimeout(r, gap));
      try {
        const res = await ask(`${GDELT}?${new URLSearchParams({ query: `${search} sourcelang:english`, mode: "artlist", format: "json",
          maxrecords: "150", sort: "datedesc", timespan: `${NEWS_HOURS}h` })}`, get);
        if (!res.ok) throw new Error(String(res.status));
        out.push(...parseGdelt(await res.json()));
      } catch { failed++; }
    }
    if (failed) missing.push(failed === SEARCHES.length ? "GDELT" : "part of GDELT");
    return out;
  })();
  const items = (await Promise.all([...official, searches])).flat();
  return { items: arrange(items, now), missing, at: now };
}
