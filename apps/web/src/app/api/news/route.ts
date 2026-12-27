import { unstable_cache } from "next/cache";
import { auth } from "@/auth";
import { collect } from "@/lib/news/feeds";
import { fromRadar } from "@/lib/news/radar";

// One read every 3 minutes is shared by everyone, so GDELT's request limit is kept. A read with nothing in it is not kept.
const headlines = unstable_cache(async () => {
  const news = await collect();
  if (!news.items.length) throw new Error("No news source answered.");
  return news;
}, ["news-1"], { revalidate: 180 });

// The radar, when the site knows its address. It is read more often, as that costs the sources nothing.
const radar = unstable_cache(async (base: string) => fromRadar(base), ["radar-1"], { revalidate: 60 });

async function read() {
  const base = process.env.RADAR_URL;
  if (base) try { return await radar(base); } catch { /* read the sources from here instead */ }
  return headlines();
}

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  if (!(await auth())?.user?.id) return reply({ error: "Sign in to read the news." }, 401);
  try { return reply(await read()); }
  catch { return reply({ error: "No news source answered. Trying again in a minute." }, 503); }
}
