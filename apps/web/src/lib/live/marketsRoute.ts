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

/**
 * A read of past sessions of one stored series. It stops before today, and before a held back
 * out of sample window on that instrument, so this page cannot be used to look into it.
 */
export function marketsRoute<T>(extra: z.ZodType<number>, name: string, run: (b: { market: string; symbol: string; before: string }, n: number) => Promise<T>) {
  return async (req: Request) => {
    const userId = (await auth())?.user?.id;
    if (!userId) return reply({ error: "Sign in to see past sessions." }, 401);
    const input = z.object({ ...series, [name]: extra }).strict().safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!input.success) return reply({ error: "Choose an instrument." }, 400);
    const { market, symbol, [name]: n } = input.data as { market: string; symbol: string } & Record<string, number>;
    const today = sessionDay(Date.now(), market === "nse" || market === "bse");
    const locked = await lockStart(userId, { market, symbol });
    const before = locked && locked < today ? locked : today;
    try {
      const data = await withEngineSlot(userId, () => run({ market, symbol, before }, n), Date.now() + 8000);
      return reply({ ...(data as object), locked_from: before === locked ? locked : null });
    } catch (e) {
      return reply({ error: e instanceof EngineError ? e.message : "Past sessions could not be read just now. Try again." }, 502);
    }
  };
}
