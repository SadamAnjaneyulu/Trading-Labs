// ICICI Breeze live order book over its Socket.IO stream. Protocol as in ICICI's breeze-connect SDK 1.0.69.
// It needs only the app key and the day's session, never the secret key, so it cannot place orders.
import { io } from "socket.io-client";
import { json, need } from "./adapters.mjs";

// The number Breeze uses for each exchange in a stream name.
const prefixes = { NSE: "4", NFO: "4", BSE: "1", BFO: "8" };

export function breezeStream(symbol) {
  const parts = /^(NSE|NFO|BSE|BFO):([1-9]\d*)$/.exec(symbol);
  if (!parts) throw new Error("Use NSE, NFO, BSE or BFO and the ICICI token, such as NSE:2885");
  return `${prefixes[parts[1]]}.2!${parts[2]}`;   // .2 is market depth
}

// A depth message is [stream, epoch seconds, levels]. The fields of a level differ by exchange.
export function breezeBook(message) {
  const [stream, time, levels] = message;
  const exchange = String(stream).split(".")[0];
  if (!Array.isArray(levels) || !Number.isFinite(time)) throw new Error("Unrecognized Breeze depth message");
  const [ask, askSize] = exchange === "1" ? [2, 3] : exchange === "8" ? [3, 4] : [4, 5];
  return {
    buy: levels.map(level => ({ price: Number(level[0]), quantity: Number(level[1]) })),
    sell: levels.map(level => ({ price: Number(level[ask]), quantity: Number(level[askSize]) })),
    timestamp: new Date(time * 1000).toISOString(),
  };
}

export async function breezeLogin(call = json) {
  // A new day's login wins over a session token left in the environment.
  let token = process.env.BREEZE_API_SESSION ? undefined : process.env.BREEZE_SESSION;
  if (!token) {
    const body = JSON.stringify({ SessionToken: need("BREEZE_API_SESSION"), AppKey: need("BREEZE_KEY") });
    const answer = await call("https://api.icicidirect.com/breezeapi/api/v1/customerdetails", {}, body);
    token = answer?.Success?.session_token;
    if (!token) throw new Error("Breeze refused the login. Log in again for a new BREEZE_API_SESSION");
  }
  const [user, key] = Buffer.from(token, "base64").toString("ascii").split(":");
  if (!user || !key) throw new Error("Unrecognized Breeze session token");
  return { user, token: key };
}

/** Subscribes to one book and returns a function giving the latest message. */
export async function breezeFeed(symbol, { login = breezeLogin, connect = io, timeoutMs = 30_000 } = {}) {
  const stream = breezeStream(symbol);
  const auth = await login();
  const socket = connect("https://livestream.icicidirect.com", {
    auth, transports: ["websocket"], extraHeaders: { "User-Agent": "python-socketio[client]/socket" },
  });
  let latest;
  socket.on("connect", () => socket.emit("join", stream));    // also after a reconnect
  socket.on("stock", message => { if (message?.[0] === stream) latest = message; });
  // The client does not reconnect by itself when the server is the one that closes.
  socket.on("disconnect", reason => {
    console.error("Breeze stream disconnected:", reason);
    if (reason === "io server disconnect") socket.connect();
  });
  await new Promise((resolve, reject) => {
    const fail = why => {
      clearTimeout(timer);
      socket.close();
      reject(new Error(`Breeze stream did not open (${why}). Log in again for a new BREEZE_API_SESSION`));
    };
    const timer = setTimeout(() => fail("timed out"), timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); resolve(); });
    socket.once("connect_error", error => fail(error.message));
  });
  const read = () => latest;
  read.connected = () => socket.connected;
  return read;
}
