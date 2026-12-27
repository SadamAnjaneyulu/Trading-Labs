/**
 * Live headlines from sources that may be shown to others with credit: GDELT (world and India news, about 15 minutes
 * behind) and the official feeds of the Fed, ECB, White House, RBI, EIA and BEA. Only the headline, the publisher, the time and a link
 * are kept, and nothing is stored.
 */
import { nodesOf } from "./graph";

export type NewsItem = {
  title: string; url: string; source: string; at: number; nodes: string[]; official: boolean;
  sites?: number;                         // how many sites ran it, when the radar counted
  dir?: "up" | "down";                    // an AI's reading of the first node; not tested on prices
};
export type News = { items: NewsItem[]; missing: string[]; at: number };

/** Every article GDELT saw in the last quarter hour, one file, with no request limit. */
const LATEST = "https://data.gdeltproject.org/gdeltv3/gal/feed.rss";
/** Its search, for the hours before that. It often refuses. */
const GDELT = "https://api.gdeltproject.org/api/v2/doc/doc";
/** One search each. GDELT asks for at most one request every five seconds. */
export const SEARCHES = [
  '("federal reserve" OR "treasury yields" OR payrolls OR "dollar index" OR "bank of japan" OR ECB OR "wall street" OR nasdaq OR nvidia OR accenture)',
  '(tariffs OR "H-1B" OR sanctions OR missile OR ceasefire OR "china stimulus" OR PBOC OR "nikkei" OR "hang seng" OR "drug pricing")',
  '(opec OR "crude oil" OR brent OR "natural gas" OR "gold prices" OR "copper prices" OR "iron ore" OR "steel prices" OR bitcoin OR ethereum)',
  '(rupee OR "reserve bank of india" OR "foreign investors" OR sensex OR nifty OR monsoon OR "india inflation" OR "india economy" OR "union budget")',
  '(infosys OR "tata consultancy" OR "hdfc bank" OR "icici bank" OR "tata motors" OR "tata steel" OR ongc OR "sun pharma" OR indigo OR "hindustan aeronautics")',
];
export const FEEDS = [
  { source: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_monetary.xml", nodes: ["usrates"] },
  { source: "ECB", url: "https://www.ecb.europa.eu/rss/press.html", nodes: ["europe"], keep: /monetary|interest rate|inflation|economy/i },
  { source: "White House", url: "https://www.whitehouse.gov/news/feed/", nodes: [], keep: /tariff|trade|sanction|export|import|h-?1b|offshor|outsourc|drug pric|oil/i },
  { source: "RBI", url: "https://rbi.org.in/pressreleases_rss.xml", nodes: ["rbi"], keep: /policy|repo|rate|liquidity|monetary|inflation|forex|reserves/i },
  { source: "EIA", url: "https://www.eia.gov/rss/todayinenergy.xml", nodes: [], keep: /oil|crude|petroleum|gasoline|opec|natural gas|lng/i },
  { source: "BEA", url: "https://apps.bea.gov/rss/rss.xml", nodes: ["usrates"] },
] as const;

/** Official feeds are slow to publish, so they are kept longer than news searches. */
export const NEWS_HOURS = 36, OFFICIAL_HOURS = 7 * 24, MOST = 150, GAP_MS = 5_500;

const tag = (item: string, name: string) => new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? "";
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
    const nodes = title && url && seen ? nodesOf(title) : [];
    return nodes.length ? [{ title, url: url!, source: String(a.domain ?? ""), nodes, official: false,
      at: Date.parse(`${seen![1]}-${seen![2]}-${seen![3]}T${seen![4]}:${seen![5]}:${seen![6]}Z`) }] : [];
  });
}

/** `seen` dates an item whose feed writes no date. */
export function parseRss(xml: string, feed: { source: string; nodes: readonly string[]; keep?: RegExp; seen?: number; zone?: string }): NewsItem[] {
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)].flatMap(([item]) => {
    const title = plain(tag(item, "title")), url = link(plain(tag(item, "link")));
    // SEBI writes "24 Dec, 2026 +0530": a comma and no clock time.
    let date = plain(tag(item, "pubDate")).replace(/^(\d{1,2} [A-Za-z]{3}), (\d{4}) (?=[+-])/, "$1 $2 00:00:00 ");
    // RBI writes India time with no zone.
    if (date && !/([+-]\d{2}:?\d{2}|GMT|UTC|UT|EST|EDT|Z)$/.test(date)) date += feed.zone ?? (feed.source === "RBI" ? " +0530" : " GMT");
    const at = date ? Date.parse(date) : feed.seen ?? NaN;
    if (!title || !url || !Number.isFinite(at) || (feed.keep && !feed.keep.test(title))) return [];
    const nodes = [...new Set([...feed.nodes, ...nodesOf(title)])];
    return nodes.length ? [{ title, url, source: feed.source, at, official: true, nodes }] : [];
  });
}

/** Items older than `since` are passed over before the costlier reading of their title and link. */
export function parseLatest(xml: string, since = 0): NewsItem[] {
  let written = "", at = NaN;               // thousands of items share a minute, so each date is read once
  return xml.split("<item>").slice(1).flatMap((item) => {
    const from = item.indexOf("<pubDate>") + 9, date = from < 9 ? "" : item.slice(from, item.indexOf("</pubDate>", from));
    if (date !== written) at = Date.parse((written = date));
    if (!(at >= since)) return [];
    const title = plain(tag(item, "title")), url = link(plain(tag(item, "link")));
    const nodes = title && url ? nodesOf(title) : [];
    return nodes.length ? [{ title, url: url!, source: new URL(url!).hostname.replace(/^www\./, ""), nodes, official: false, at }] : [];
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
  const latest = (async () => {
    try {
      const res = await ask(LATEST, get);
      if (!res.ok) throw new Error(String(res.status));
      return parseLatest(await res.text());
    } catch { missing.push("GDELT latest"); return []; }
  })();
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
    if (failed) missing.push(failed === SEARCHES.length ? "GDELT search (earlier hours)" : "part of GDELT search");
    return out;
  })();
  const items = (await Promise.all([...official, latest, searches])).flat();
  return { items: arrange(items, now), missing, at: now };
}
