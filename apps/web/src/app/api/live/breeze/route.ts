import "server-only";
import { z } from "zod";
import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { BreezeFeedError, contracts, dailyCloses, expiryMoment, liveCentre, market, movedPast, nearStrikes, openExpiries } from "@/lib/live/breeze";
import { openStream } from "@/lib/live/breezeStream";

// The stream is held for as long as one function may run; the page then opens the next one.
export const maxDuration = 300;
const HOLD_MS = 285_000;
const EVERY_MS = 500;
// The whole chain goes out this often, which also drops quotes that have gone quiet.
const FULL_EVERY_MS = 5_000;
const MOVE_EVERY_MS = 60_000;
const STRIKES_CHOSEN = 20, STRIKES_OTHER = 12, OTHER_EXPIRIES = 2;
// Stream names of the indices themselves. ICICI's SDK documents NIFTY 50. NIFTY BANK is the NSE name and is
// not documented: when nothing arrives for it, the page goes on showing the one minute prices.
const INDEX_STREAM: Record<string, string> = { NIFTY: "NIFTY 50", CNXBAN: "NIFTY BANK" };

const Query = z.object({
  code: z.string().regex(/^[A-Z0-9&-]{2,20}$/),
  expiry: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional(),
  centre: z.coerce.number().positive().max(1e9).optional(),
});
const reply = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * GET ?code=NIFTY[&expiry=2026-03-10][&centre=22000]: server sent events.
 * `meta` once (expiries and daily closes), then `tick` with what changed every half second, the whole `chain`
 * every five seconds, `index` when the index itself has a new price, and `problem` if it cannot go on.
 */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to view your market feed." }, 401);
  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return reply({ error: "Choose an underlying." }, 400);
  const { code, expiry, centre } = parsed.data;

  let close: (() => void) | undefined;
  let stopped = false;
  const stop = () => { stopped = true; close?.(); };
  req.signal.addEventListener("abort", stop);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(out) {
      const send = (event: string, data: unknown) => {
        if (stopped) return;
        try { out.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
        catch { stop(); }
      };
      try {
        const login = await breezeLive(userId);
        if (!login) return send("problem", { login: true, error: "Log in to ICICI on the Brokers page. The login lasts one day." });
        const list = await contracts(code);
        const expiries = openExpiries(list);
        const chosen = expiry && expiries.includes(expiry) ? expiry : expiries[0];
        if (!chosen) return send("problem", { error: `No open option expiry for ${code}.` });
        const closes = await dailyCloses(code, login).catch((e: unknown) => {
          console.error("breeze daily closes failed", e);
          return null;
        });
        const middle = centre ?? closes?.closes.at(-1);
        if (!middle) return send("problem", { error: "No recent price for the underlying, so the strikes to watch are unknown. Log in to ICICI again and retry." });
        const others = expiries.filter((d) => d > chosen).slice(0, OTHER_EXPIRIES);
        const wants = (at: number) => [
          ...nearStrikes(list, chosen, at, STRIKES_CHOSEN).map((contract) => ({ contract, depth: true })),
          ...others.flatMap((d) => nearStrikes(list, d, at, STRIKES_OTHER).map((contract) => ({ contract, depth: false }))),
        ];
        const feed = await openStream(market(code).options, wants(middle), login.sessionToken, undefined, INDEX_STREAM[code]);
        close = feed.close;
        if (stopped) return feed.close();
        let centred = middle, movedAt = 0;
        const meta = () => send("meta", { expiries, expiry: chosen, closes, subscribed: feed.subscribed(), centre: centred });
        meta();
        const until = Date.now() + HOLD_MS;
        let fullAt = 0, connected = true, indexAt = 0;
        while (!stopped && Date.now() < until) {
          await new Promise((r) => setTimeout(r, EVERY_MS));
          const index = feed.index();
          if (index && index.at !== indexAt) { indexAt = index.at; send("index", index); }
          const changes = feed.changes();
          const state = Date.now() - fullAt >= FULL_EVERY_MS ? feed.state() : null;
          if (state) {
            fullAt = Date.now();
            connected = state.connected;
            send("chain", state);
          } else if (connected && changes.slices.length) send("tick", { chain: changes });
          // Yesterday's close picks the first strikes. Once quotes arrive, follow the underlying.
          if (!state || Date.now() - movedAt < MOVE_EVERY_MS) continue;
          const spot = liveCentre(state.chain.slices.find((s) => s.expiry === expiryMoment(chosen))?.quotes ?? []);
          if (spot && movedPast(list, chosen, centred, spot, STRIKES_CHOSEN / 2)) {
            centred = spot;
            movedAt = Date.now();
            feed.watch(wants(spot));
            meta();                                    // the page opens its next connection around this centre
          }
        }
      } catch (e) {
        if (!(e instanceof BreezeFeedError)) console.error("breeze live stream failed", e);
        send("problem", { error: e instanceof BreezeFeedError ? e.message : "The ICICI feed failed. Retrying may help." });
      } finally {
        close?.();
        try { out.close(); } catch { /* the reader has gone */ }
      }
    },
    cancel: stop,
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
