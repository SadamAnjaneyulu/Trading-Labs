import "server-only";
import { io, type Socket } from "socket.io-client";
import { applyMessage, BreezeFeedError, expiryMoment, streamName, type Contract } from "./breeze";
import type { Chain, Quote } from "./types";

type Want = { contract: Contract; depth: boolean };

/** The user's id and key for the stream sit, base64 encoded, in the session token of today's login. */
export function streamAuth(sessionToken: string) {
  const [user, token] = Buffer.from(sessionToken, "base64").toString("ascii").split(":");
  if (!user || !token) throw new BreezeFeedError("ICICI's session token is not in the expected form. Log in again.");
  return { user, token };
}

/**
 * Holds one Breeze stream and keeps the latest message of every subscribed contract.
 * `chain()` gives what has arrived so far; a contract that has not sent anything is left out.
 */
export async function openStream(exchange: "NFO" | "BFO", wants: Want[], sessionToken: string, connect = io) {
  const quotes = new Map<string, { quote: Quote; expiry: string }>();
  const streams: string[] = [];
  const byStream = new Map<string, Quote>();
  for (const { contract, depth } of wants) {
    const quote: Quote = { strike: contract.strike, right: contract.right };
    quotes.set(contract.token, { quote, expiry: contract.expiry });
    for (const kind of depth ? (["quote", "depth"] as const) : (["quote"] as const)) {
      const name = streamName(exchange, kind, contract.token);
      streams.push(name);
      byStream.set(name, quote);
    }
  }
  const socket: Socket = connect("https://livestream.icicidirect.com", {
    auth: streamAuth(sessionToken), transports: ["websocket"], extraHeaders: { "User-Agent": "python-socketio[client]/socket" },
  });
  const heard = new Set<Quote>();
  let messages = 0, unknown = 0, last = 0;
  socket.on("connect", () => { for (const name of streams) socket.emit("join", name); });   // also after a reconnect
  socket.on("stock", (message: unknown[]) => {
    const quote = byStream.get(String(message?.[0]));
    if (!quote) return;
    if (applyMessage(quote, message)) { heard.add(quote); messages++; last = Date.now(); }
    else unknown++;
  });
  socket.on("disconnect", (reason: string) => {
    if (reason === "io server disconnect") socket.connect();     // the client does not reconnect from this by itself
  });
  await new Promise<void>((resolve, reject) => {
    const fail = (why: string) => {
      clearTimeout(timer);
      socket.close();
      reject(new BreezeFeedError(`ICICI's stream did not open (${why}). Log in to ICICI again on the Brokers page.`));
    };
    const timer = setTimeout(() => fail("timed out"), 20_000);
    socket.once("connect", () => { clearTimeout(timer); resolve(); });
    socket.once("connect_error", (error: Error) => fail(error.message));
  });
  return {
    subscribed: streams.length,
    state() {
      const slices = new Map<string, Quote[]>();
      for (const { quote, expiry } of quotes.values()) {
        if (!heard.has(quote)) continue;
        const list = slices.get(expiry) ?? [];
        list.push(quote);
        slices.set(expiry, list);
      }
      const chain: Chain = {
        at: new Date().toISOString(),
        slices: [...slices].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ expiry: expiryMoment(day), quotes: list })),
      };
      return { chain, connected: socket.connected, contracts: quotes.size, heard: heard.size, messages, unknown, last };
    },
    close: () => { socket.close(); },
  };
}
