/** Reads the news radar (services/radar), the Cloudflare Worker that reads more sources than the site can and reads them all day. */
import type { News, NewsItem } from "./feeds";
import { node } from "./graph";

const STOPPED_AFTER = 2 * 3_600_000;

/** Takes only what the panel can show safely: a title, an https link and points that are on the map. */
export async function fromRadar(base: string, get: typeof fetch = fetch): Promise<News> {
  const res = await get(`${base.replace(/\/+$/, "")}/news`, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
  if (!res.ok) throw new Error(`Radar: ${res.status}`);
  const body = await res.json() as { items?: unknown; missing?: unknown; at?: unknown };
  const items = (Array.isArray(body.items) ? body.items as Record<string, unknown>[] : []).flatMap((i): NewsItem[] => {
    const nodes = Array.isArray(i?.nodes) ? (i.nodes as unknown[]).filter((n): n is string => typeof n === "string" && !!node(n)) : [];
    if (typeof i?.title !== "string" || typeof i.url !== "string" || !i.url.startsWith("https://") || !Number.isFinite(i.at) || !nodes.length) return [];
    return [{ title: i.title, url: i.url, source: String(i.source ?? ""), at: i.at as number, nodes, official: i.official === true,
      sites: Number(i.sites) || 1, dir: i.dir === "up" || i.dir === "down" ? i.dir : undefined }];
  });
  if (!items.length) throw new Error("Radar: nothing to show");
  const at = Number(body.at) || Date.now();
  // A radar that has stopped reading still answers with what it last stored, so only old news means it has stopped.
  if (!items.some((i) => at - i.at < STOPPED_AFTER)) throw new Error("Radar: stopped");
  return { items, missing: Array.isArray(body.missing) ? body.missing.map(String) : [], at };
}
