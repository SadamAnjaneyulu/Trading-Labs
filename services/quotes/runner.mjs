import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { setTimeout as delay } from "node:timers/promises";
import { json, need, poll, normalize } from "./adapters.mjs";

const url = new URL("/api/v1/paper", need("LAB_ORIGIN"));
if (url.protocol !== "https:" && url.hostname !== "127.0.0.1") throw new Error("Use an HTTPS Trading Labs origin");
const headers = { Authorization: "Bearer " + need("LAB_KEY") };
const bookId = need("BOOK_ID");
const book = (await json(url, headers)).find(x => x.id === bookId);
if (!book || book.provider === "Manual") throw new Error("Select a configured feed book");
const { symbol, provider } = book;
const interval = Number(process.env.INTERVAL_MS || 5000);
if (!Number.isInteger(interval) || interval < 1000 || interval > 30000) throw new Error("Use 1000–30000 ms");
console.log("Paper quotes only", provider, symbol);
let last = book.state.quote?.at;
async function publish(q) {
  if (last && q.at <= last) return;
  const result = await json(url, headers, JSON.stringify({ bookId, provider, symbol, command: { kind: "tick", quote: q } }), "POST");
  last = q.at;
  console.log(last, result.event?.action ?? "Marked");
}
if (provider === "ProjectX") {
  const token = need("PROJECTX_TOKEN");
  const hub = new HubConnectionBuilder().withUrl("https://rtc.topstepx.com/hubs/market", { accessTokenFactory: () => token })
    .configureLogging(LogLevel.None).withAutomaticReconnect().build();
  let latest = null;
  hub.on("GatewayQuote", (contractId, data) => {
    if (contractId !== symbol) return;
    try { latest = normalize(provider, symbol, { contractId, data }); } catch { latest = null; }
  });
  const subscribe = () => hub.invoke("SubscribeContractQuotes", symbol);
  hub.onreconnected(() => subscribe().catch(() => process.exit(1)));
  hub.onclose(() => process.exit(1));
  try { await hub.start(); await subscribe(); } catch { console.error("Market connection failed"); process.exit(1); }
  while (true) {
    await delay(interval);
    const q = latest; latest = null;
    if (q) try { await publish(q); } catch { console.error("Quote rejected. Verify time, mapping and connection."); }
  }
} else {
  for (let failures = 0; failures < 5;) {
    try { await publish(await poll(provider, symbol)); failures = 0; }
    catch { console.error("Quote failed. Verify session, entitlement, instrument, trading hours and clock."); failures++; }
    await delay(interval);
    if (failures === 5) process.exitCode = 1;
  }
}
