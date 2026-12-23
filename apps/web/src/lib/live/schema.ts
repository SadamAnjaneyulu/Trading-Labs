/** What the live routes accept from the page. The engine checks the same limits again. */
import { z } from "zod";

export const stamp = z.string().min(10).max(40);
const price = z.number().min(0).max(1e10);
const size = z.number().min(0).max(1e13);
const quote = z.object({
  strike: z.number().positive().max(1e9), right: z.enum(["C", "P"]),
  bid: price.optional(), ask: price.optional(), bid_size: size.optional(), ask_size: size.optional(),
  ltp: price.optional(), oi: size.optional(), volume: size.optional(),
  oi_change: z.number().min(-1e13).max(1e13).optional(), prev: price.optional(),
  depth: z.array(z.tuple([size, size, size, size])).max(5).optional(),
});
export const slice = z.object({ expiry: stamp, quotes: z.array(quote).max(500) });
export const heston = z.object({
  v0: z.number().min(1e-4).max(9), kappa: z.number().min(0.05).max(30), theta: z.number().min(1e-4).max(9),
  xi: z.number().min(0.01).max(10), rho: z.number().min(-0.995).max(0.995),
});
