import "server-only";
import { auth } from "@/auth";
import { breezeLive } from "@/lib/brokers/store";
import { BreezeFeedError, shares } from "@/lib/live/breeze";
import { openShare } from "@/lib/live/breezeStream";

export const maxDuration = 300;
const HOLD_MS = 285_000;
const EVERY_MS = 1_000;

const reply = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** GET ?code=TATSTE: server sent events. `quote` when a message has arrived, `problem` if it cannot go on. */
export async function GET(req: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return reply({ error: "Sign in to view your market feed." }, 401);
  const code = new URL(req.url).searchParams.get("code") ?? "";
  if (!/^[A-Z0-9&-]{2,20}$/.test(code)) return reply({ error: "Choose a stock." }, 400);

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
        const share = (await shares()).find((s) => s.code === code);
        if (!share) return send("problem", { error: `${code} is not in ICICI's NSE share list.` });
        const feed = await openShare(share.token, login.sessionToken);
        close = feed.close;
        if (stopped) return feed.close();
        const until = Date.now() + HOLD_MS;
        let sent = 0;
        while (!stopped && Date.now() < until) {
          await new Promise((r) => setTimeout(r, EVERY_MS));
          const state = feed.state();
          if (state.quote && state.at !== sent) { sent = state.at; send("quote", { ...state.quote, at: state.at }); }
        }
      } catch (e) {
        if (!(e instanceof BreezeFeedError)) console.error("breeze share stream failed", e);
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
