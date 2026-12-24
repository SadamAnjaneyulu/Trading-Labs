import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { db } from "@/lib/db";
import { settle } from "@/lib/live/record";

export const maxDuration = 60;

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** The forecasts the site has shown this user, with what happened after each. Outcomes are filled in here. */
export async function GET() {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to see the record." }, 401);
  const login = await breezeLive(userId).catch(() => null);
  const waiting = await settle(userId, login ?? undefined);
  const [rows, saved, settled] = await Promise.all([
    db.forecastRecord.findMany({
      where: { userId }, orderBy: { createdAt: "desc" }, take: 30,
      select: { id: true, kind: true, day: true, asAt: true, horizonEnd: true, price: true, sdPoints: true, upChance: true, outClose: true, moveSd: true, stale: true, dayOpen: true, createdAt: true, outcomeAt: true },
    }),
    db.forecastRecord.count({ where: { userId } }),
    db.forecastRecord.count({ where: { userId, outClose: { not: null } } }),
  ]);
  return reply({ rows, saved, settled, waiting });
}
