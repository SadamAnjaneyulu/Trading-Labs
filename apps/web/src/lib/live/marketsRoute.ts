import { z } from "zod";
import { auth } from "@/auth";
import { EngineError } from "@/lib/engine";
import { lockStart } from "@/lib/research/tools";
import { withEngineSlot } from "@/lib/slots";
import { sessionDay } from "./session";

const series = {
  market: z.string().regex(/^[a-z_-]{1,32}$/),
  symbol: z.string().regex(/^[A-Z0-9._-]{1,64}$/),
};
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

type Series = { market: string; symbol: string; before: string };

/** The first India date that is not finished: today while the session runs, tomorrow once it has closed. */
function unfinished(now: number) {
  const day = sessionDay(now, true);
  return now >= Date.parse(`${day}T15:30:00+05:30`) ? sessionDay(now + 86_400_000, true) : day;
}

/**
 * A read of finished sessions of one stored series. It stops before the session in progress, and before a held back
 * out of sample window on that instrument, so this page cannot be used to look into it. `prepare` gathers anything
 * slow before an engine slot is taken.
 */
export function marketsRoute<T, E extends object = object>(
  extra: z.ZodType<number>, name: string, run: (b: Series & E, n: number) => Promise<T>,
  prepare?: (userId: string, series: Series) => Promise<E>,
) {
  return async (req: Request) => {
    const userId = (await auth())?.user?.id;
    if (!userId) return reply({ error: "Sign in to see past sessions." }, 401);
    const input = z.object({ ...series, [name]: extra }).strict().safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!input.success) return reply({ error: "Choose an instrument." }, 400);
    const { market, symbol, [name]: n } = input.data as { market: string; symbol: string } & Record<string, number>;
    const now = Date.now(), end = market === "nse" || market === "bse" ? unfinished(now) : sessionDay(now, false);
    const locked = await lockStart(userId, { market, symbol });
    const before = locked && locked < end ? locked : end;
    try {
      const series = { market, symbol, before };
      const more = (await prepare?.(userId, series)) ?? ({} as E);
      const data = await withEngineSlot(userId, () => run({ ...series, ...more } as Series & E, n), Date.now() + 8000);
      return reply({ ...(data as object), locked_from: before === locked ? locked : null });
    } catch (e) {
      return reply({ error: e instanceof EngineError ? e.message : "Past sessions could not be read just now. Try again." }, 502);
    }
  };
}
