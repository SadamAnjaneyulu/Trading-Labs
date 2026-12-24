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
/** `index` also watches an index by its ICICI stream name, such as "NIFTY 50". It is not a contract and is kept apart. */
export async function openStream(exchange: "NFO" | "BFO", wants: Want[], sessionToken: string, connect = io, index?: string) {
  const indexName = index ? streamName("NFO", "quote", index) : "";     // NSE cash and NSE options share the number
  let spot: { price: number; at: number } | null = null;
  let quotes = new Map<string, { quote: Quote; expiry: string }>();
  let byStream = new Map<string, Quote>();
  const changed = new Set<Quote>();                             // spoke since `changes` was last asked
  /** Sets the contracts watched. Those watched before keep what they have said. */
  function choose(next: Want[]) {
    const nextQuotes: typeof quotes = new Map(), nextStreams: typeof byStream = new Map();
    for (const { contract, depth } of next) {
      const quote: Quote = quotes.get(contract.token)?.quote ?? { strike: contract.strike, right: contract.right };
      nextQuotes.set(contract.token, { quote, expiry: contract.expiry });
      for (const kind of depth ? (["quote", "depth"] as const) : (["quote"] as const)) {
        nextStreams.set(streamName(exchange, kind, contract.token), quote);
      }
    }
    quotes = nextQuotes;
    byStream = nextStreams;
  }
  choose(wants);
  const socket: Socket = connect("https://livestream.icicidirect.com", {
    auth: streamAuth(sessionToken), transports: ["websocket"], extraHeaders: { "User-Agent": "python-socketio[client]/socket" },
  });
  // Arrival time is local to this socket. Heartbeats must never renew quotes.
  const heard = new WeakMap<Quote, number>(), depthAt = new WeakMap<Quote, number>();
  const ttl = 30_000;
  let messages = 0, unknown = 0, last = 0;
  // How long after ICICI's own time stamp each book arrived here, newest 50.
  const late: number[] = [];
  socket.on("connect", () => {                                                                       // also after a reconnect
    for (const name of byStream.keys()) socket.emit("join", name);
    if (indexName) socket.emit("join", indexName);
  });
  socket.on("stock", (message: unknown[]) => {
    if (indexName && message?.[0] === indexName) {
      const price = Number(message[2]);
      if (price > 0) spot = { price, at: Date.now() };
      return;
    }
    const quote = byStream.get(String(message?.[0]));
    if (!quote) return;
    if (applyMessage(quote, message)) {
      messages++;
      last = Date.now();
      heard.set(quote, last);
      changed.add(quote);
      if (String(message[0]).includes(".2!")) {
        depthAt.set(quote, last);
        // A book carries its time in seconds. Anything far off is another clock or zone, and is not counted.
        const delay = last / 1000 - Number(message[1]);
        if (delay > -5 && delay < 600 && late.push(Math.max(0, delay)) > 50) late.shift();
      }
    }
    else unknown++;
  });
  socket.on("disconnect", (reason: string) => {
    changed.clear();
    late.length = 0;
    for (const { quote } of quotes.values()) {
      heard.delete(quote);
      depthAt.delete(quote);
    }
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
  /** The quotes given, by expiry, without any that have been quiet too long. */
  function chainOf(entries: Iterable<{ quote: Quote; expiry: string }>, now: number) {
    const slices = new Map<string, Quote[]>();
    let newest = 0;
    for (const { quote, expiry } of entries) {
      const at = heard.get(quote);
      if (!at || now - at > ttl) continue;
      newest = Math.max(newest, at);
      const list = slices.get(expiry) ?? [];
      const snapshot = { ...quote };
      if (now - (depthAt.get(quote) ?? 0) > ttl) delete snapshot.depth;
      list.push(snapshot);
      slices.set(expiry, list);
    }
    const chain: Chain = {
      at: new Date(newest || now).toISOString(),
      slices: [...slices].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ expiry: expiryMoment(day), quotes: list })),
    };
    return chain;
  }
  return {
    subscribed: () => byStream.size,
    /** Moves the subscriptions on the open socket, with the SDK's "leave" and "join". */
    watch(next: Want[]) {
      const before = byStream;
      choose(next);
      if (!socket.connected) return;                             // the connect handler joins the new set
      for (const name of before.keys()) if (!byStream.has(name)) socket.emit("leave", name);
      for (const name of byStream.keys()) if (!before.has(name)) socket.emit("join", name);
    },
    state() {
      const chain = chainOf(quotes.values(), Date.now());
      const middle = [...late].sort((x, y) => x - y)[late.length >> 1];
      return { chain, connected: socket.connected, contracts: quotes.size, heard: chain.slices.reduce((n, s) => n + s.quotes.length, 0),
        messages, unknown, last, lag: middle ?? null };
    },
    /** Only what has spoken since this was last asked. Far smaller than `state`, so it can be sent often. */
    changes() {
      const spoke = [...quotes.values()].filter((entry) => changed.has(entry.quote));
      changed.clear();
      return chainOf(spoke, Date.now());
    },
    /** The index's last price, or null when it has been quiet too long or was never watched. */
    index: () => (spot && Date.now() - spot.at <= ttl ? spot : null),
    close: () => { socket.close(); },
  };
}

/** A live price and five level book of one NSE share or index, on a stream of its own. */
export async function openShare(token: string, sessionToken: string, connect = io) {
  const feed = await openStream("NFO", [{ contract: { token, expiry: "1970-01-01", strike: 0, right: "C" }, depth: true }], sessionToken, connect);
  return { state: () => { const s = feed.state(); return { quote: s.chain.slices[0]?.quotes[0] ?? null, at: s.last, connected: s.connected }; }, close: feed.close };
}
