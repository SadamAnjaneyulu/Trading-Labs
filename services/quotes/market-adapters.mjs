import { breezeBook } from "./breeze-feed.mjs";
import { depthQuoteRow, dhanCredentials, indiaTime, json, requestDepthQuote } from "./adapters.mjs";

export const maxAge = { depth: 30_000, iv: 90_000 };
const maxFuture = 2_000;
const dayMs = 86_400_000;
const indiaOffsetMs = 330 * 60_000;
const positive = (value, max) => Number.isFinite(value) && value > 0 && value <= max;

export function dhanInstrument(symbol) {
  const parts = /^([A-Z_]+):([1-9]\d*)(?::(CE|PE))?$/.exec(symbol);
  if (!parts || !Number.isSafeInteger(Number(parts[2]))) throw new Error("Use a Dhan segment and security ID");
  return { segment: parts[1], id: Number(parts[2]), side: parts[3] };
}

export function validExpiry(value) {
  const time = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function quoteTime(value, receivedAt) {
  if (value === undefined || value === null || value === "") return { at: new Date(receivedAt).toISOString(), clock: "observed" };
  const at = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? new Date(value).toISOString() : indiaTime(value);
  if (Date.parse(at) > receivedAt + maxFuture) throw new Error("Future exchange timestamp");
  return { at, clock: "exchange" };
}

export function assertFresh(snapshot, now, ageLimit) {
  const at = Date.parse(snapshot.at);
  if (!Number.isFinite(at) || at > now + maxFuture || now - at > ageLimit) throw new Error("Market snapshot is outside its freshness window");
}

function validPacket(packet) {
  if (!packet?.data || (packet.status !== undefined && packet.status !== "success")) throw new Error("Provider returned no market data");
}

function bookSide(levels, direction) {
  if (!Array.isArray(levels)) throw new Error("Missing market depth");
  const order = levels.filter(level => !(level?.price === 0 && level?.quantity === 0));
  if (order.some(level => !positive(level?.price, 1e10) || !positive(level?.quantity, 1e12))) throw new Error("Invalid market depth level");
  order.sort((a, b) => direction * (a.price - b.price));
  if (order.some((level, index) => index && level.price === order[index - 1].price)) throw new Error("Duplicate market depth level");
  return order;
}

// Breeze pushes its book over a stream, so there is nothing to request.
function pushedBook(feed) {
  const message = feed();
  if (!message) throw new Error("No Breeze depth received yet");
  const { buy, sell, timestamp } = breezeBook(message);
  return { depth: { buy, sell }, timestamp };
}

async function readDepth({ provider, symbol, levels, feed }, call, now) {
  let quote;
  if (provider === "ICICI Direct") quote = pushedBook(feed);
  else {
    const packet = await requestDepthQuote(provider, symbol, call);
    validPacket(packet);
    quote = depthQuoteRow(provider, symbol, packet);
  }
  const receivedAt = now();
  const buy = bookSide(quote?.depth?.buy, -1);
  const sell = bookSide(quote?.depth?.sell, 1);
  if (!buy.length || !sell.length || buy[0].price >= sell[0].price) throw new Error("Missing positive two-sided spread");
  const rows = buy.slice(0, Math.min(levels, sell.length)).map((bid, i) =>
    [bid.price, bid.quantity, sell[i].price, sell[i].quantity]);
  return { rows, ...quoteTime(quote.timestamp, receivedAt) };
}

async function readChain(instrument, expiry, headers, call, now) {
  const body = JSON.stringify({ UnderlyingScrip: instrument.id, UnderlyingSeg: instrument.segment, Expiry: expiry });
  const packet = await call("https://api.dhan.co/v2/optionchain", headers, body, "POST");
  const receivedAt = now();
  validPacket(packet);
  const { oc, last_price: spot } = packet.data;
  if (!oc || typeof oc !== "object" || Array.isArray(oc)) throw new Error("Missing Dhan option chain");
  return { expiry, spot, oc, ...quoteTime(packet.data.timestamp, receivedAt) };
}

function daysToExpiry(expiry, at) {
  return Date.parse(expiry) / dayMs - Math.floor((at + indiaOffsetMs) / dayMs);
}

async function readSurface({ symbol, expiries }, call, now) {
  const instrument = dhanInstrument(symbol);
  const side = instrument.side.toLowerCase();
  const headers = dhanCredentials();
  const chains = [];
  const startedAt = now();
  const activeExpiries = expiries.filter(expiry => {
    const days = daysToExpiry(expiry, startedAt);
    return days >= 1 && days <= 3650;
  });
  if (activeExpiries.length < 2) throw new Error("Use at least two future Dhan expiries");
  // Dhan allows independent expiry requests concurrently, with a cooldown per expiry.
  for (let start = 0; start < activeExpiries.length; start += 8) {
    const batch = activeExpiries.slice(start, start + 8);
    const results = await Promise.allSettled(batch.map(expiry => readChain(instrument, expiry, headers, call, now)));
    if (results.some(result => result.status === "rejected")) throw new Error("Dhan option chain request failed");
    chains.push(...results.map(result => result.value));
  }
  const { at, clock } = chains.reduce((earliest, chain) => chain.at < earliest.at ? chain : earliest);
  const observedAt = Date.parse(at);
  const strikes = new Map();
  const rows = [];
  for (const chain of chains) {
    const days = daysToExpiry(chain.expiry, observedAt);
    if (days < 1 || days > 3650) continue;
    const seen = new Set();
    for (const [key, option] of Object.entries(chain.oc)) {
      const strike = Number(key);
      const iv = option?.[side]?.implied_volatility;
      if (!/^\d+(?:\.\d+)?$/.test(key) || !positive(strike, 1e10) || !positive(iv, 1000)) continue;
      if (seen.has(strike)) throw new Error("Duplicate strike in Dhan option chain");
      seen.add(strike);
      strikes.set(strike, (strikes.get(strike) ?? 0) + 1);
      rows.push([days, strike, iv]);
    }
  }
  // Prefer strikes reported at more expiries, then strikes closer to a vendor spot observation.
  const spot = chains.find(chain => positive(chain.spot, 1e10))?.spot ?? 0;
  const selected = new Set([...strikes.keys()].sort((a, b) =>
    strikes.get(b) - strikes.get(a) || Math.abs(a - spot) - Math.abs(b - spot) || a - b).slice(0, 60));
  const surface = rows.filter(([, strike]) => selected.has(strike)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (surface.length < 4 || new Set(surface.map(row => row[0])).size < 2 || selected.size < 2) throw new Error("Insufficient Dhan IV observations");
  return { at, clock, rows: surface };
}

export async function readMarket(config, call = json, now = Date.now) {
  const { kind, symbol, provider } = config;
  const { at, clock, rows } = await (kind === "depth" ? readDepth(config, call, now) : readSurface(config, call, now));
  const snapshot = { kind, symbol, provider, at, clock, rows };
  assertFresh(snapshot, now(), config.maxAgeMs ?? maxAge[kind]);
  return snapshot;
}
