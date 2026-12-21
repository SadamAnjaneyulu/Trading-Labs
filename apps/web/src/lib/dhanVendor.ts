import "server-only";
import { maxAge, validateRows, type Kind } from "./market";

export type Credentials = { clientId: string; token: string };
type Fields = Record<string, unknown>;
type QuoteTime = { at: string; clock: "exchange" | "observed" };
type Snapshot = QuoteTime & { rows: number[][] };
type Side = "ce" | "pe";

export class DhanError extends Error {
  constructor(message: string, readonly expired = false) {
    super(message);
    this.name = "DhanError";
  }
}

const dayMs = 86_400_000;
const indiaOffsetMs = 330 * 60_000;
const authCodes = new Set(["807", "808", "809", "810", "DH-901"]);
const accessCodes = new Set(["806", "DH-902"]);
const rateCodes = new Set(["805", "DH-904", "RL001"]);
const invalidCredentials = () => new DhanError("Dhan rejected the client ID or access token. Reconnect with a valid token.", true);
const noDataAccess = () => new DhanError("An active Dhan Data API subscription is required.");
const rateLimited = () => new DhanError("Dhan requests are temporarily rate limited.");

function fields(value: unknown): Fields | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

// The cloud collector coordinates invocations across instances. These reservations also
// protect concurrent requests made in one instance, including manual connection checks.
const reservations = new Map<string, number>();
const optionWindows = new Map<string, Map<string, number>>();

function reserve(clientId: string, names: string[], wait: number, underlying?: string) {
  const now = Date.now();
  for (const [key, expires] of reservations) if (expires <= now) reservations.delete(key);
  for (const [account, scrips] of optionWindows) {
    for (const [scrip, expires] of scrips) if (expires <= now) scrips.delete(scrip);
    if (!scrips.size) optionWindows.delete(account);
  }
  const keys = names.map(name => `${clientId}/${name}`);
  if (keys.some(key => reservations.has(key))) throw rateLimited();
  if (underlying) {
    const scrips = optionWindows.get(clientId) ?? new Map<string, number>();
    if (!scrips.has(underlying) && scrips.size >= 10) throw rateLimited();
    scrips.set(underlying, now + 8000);
    optionWindows.set(clientId, scrips);
  }
  for (const key of keys) reservations.set(key, now + wait);
}

function providerError(status: number, packet: Fields | undefined) {
  const errors = [packet, fields(packet?.remarks), fields(packet?.data)];
  const codes = errors.flatMap(error => Object.keys(error ?? {}).filter(key => /^\d{3}$/.test(key)).concat(
    [error?.errorCode, error?.error_code, error?.code].map(String),
  ));
  if (codes.some(code => authCodes.has(code))) return invalidCredentials();
  if (codes.some(code => accessCodes.has(code))) return noDataAccess();
  if (status === 429 || codes.some(code => rateCodes.has(code))) return rateLimited();
  if (status === 401) return invalidCredentials();
  if (status === 403) return noDataAccess();
  if (status >= 300 || !packet || (packet.status !== undefined && packet.status !== "success")) {
    return new DhanError("Dhan did not return usable data.");
  }
}

async function request(credentials: Credentials, path: string, body?: object) {
  let response: Response;
  try {
    response = await fetch(`https://api.dhan.co/v2${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined
        ? { "access-token": credentials.token, dhanClientId: credentials.clientId }
        : { "access-token": credentials.token, "client-id": credentials.clientId, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new DhanError("Dhan is unreachable or the request timed out.");
  }
  const packet = fields(await response.json().catch(() => undefined));
  const failure = providerError(response.status, packet);
  if (failure) throw failure;
  if (!packet) throw new DhanError("Dhan did not return usable data.");
  return { packet, receipt: Date.now() };
}

function instrument(symbol: string) {
  const match = /^([A-Z_]+):([1-9]\d*)$/.exec(symbol);
  const id = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(id) || match.index + match[0].length !== symbol.length) {
    throw new DhanError("Use a Dhan segment and security ID.");
  }
  return { segment: match[1], id };
}

function dateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function timestamp(value: unknown) {
  if (typeof value !== "string") return NaN;
  const indian = /^(\d{2})[/-]([a-z]{3}|\d{2})[/-](\d{4}) ([0-9:.]+)$/i.exec(value);
  if (indian) {
    const month = /[a-z]/i.test(indian[2])
      ? String("jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(indian[2].toLowerCase()) + 1).padStart(2, "0")
      : indian[2];
    value = `${indian[3]}-${month}-${indian[1]}T${indian[4]}`;
  }
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d:\d\d)?$/.exec(String(value));
  if (!match || !dateOnly(match[1])) return NaN;
  return Date.parse(`${match[1]}T${match[2]}${match[3] ?? "+05:30"}`);
}

function jwtExpiry(token: string) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[1].length > 8192) return NaN;
  try {
    const payload = fields(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    return typeof payload?.exp === "number" ? payload.exp * 1000 : NaN;
  } catch { return NaN; }
}

export async function verifyDhan(credentials: Credentials): Promise<{ expiresAt: Date }> {
  const { packet, receipt } = await request(credentials, "/profile");
  const profile = fields(packet.data) ?? packet;
  const { dhanClientId, tokenValidity, expiryTime, dataPlan, dataValidity } = profile;
  if ((typeof dhanClientId !== "string" && typeof dhanClientId !== "number") || String(dhanClientId) !== credentials.clientId) {
    throw invalidCredentials();
  }
  const plan = typeof dataPlan === "string" ? dataPlan.trim().toLowerCase() : dataPlan;
  const dataEnds = dateOnly(dataValidity) ? Date.parse(dataValidity) + dayMs - indiaOffsetMs : timestamp(dataValidity);
  if (plan === false || ["inactive", "expired", "unsubscribed", "not subscribed", "none", "no"].some(state => plan === state) || dataEnds <= receipt) {
    throw noDataAccess();
  }
  // The authenticated profile confirms identity. Additional expiry metadata can only shorten the collection window.
  const reported = [timestamp(tokenValidity), timestamp(expiryTime), jwtExpiry(credentials.token)].filter(Number.isFinite);
  const expiresAt = Math.min(receipt + dayMs, ...reported);
  if (expiresAt <= receipt) throw invalidCredentials();
  return { expiresAt: new Date(expiresAt) };
}

function daysToExpiry(expiry: string, at: number) {
  return Date.parse(expiry) / dayMs - Math.floor((at + indiaOffsetMs) / dayMs);
}

export async function expiries(credentials: Credentials, underlying: string): Promise<string[]> {
  const { segment, id } = instrument(underlying);
  reserve(credentials.clientId, [`expiries/${underlying}`], 3000, underlying);
  const { packet, receipt } = await request(credentials, "/optionchain/expirylist", { UnderlyingScrip: id, UnderlyingSeg: segment });
  if (!Array.isArray(packet.data)) throw new DhanError("Dhan returned an invalid expiry list.");
  return [...new Set(packet.data.filter(dateOnly))].filter(expiry => {
    const days = daysToExpiry(expiry, receipt);
    return days >= 1 && days <= 3650;
  }).sort().slice(0, 4);
}

function assertFresh(kind: Kind, at: number, now: number) {
  const age = now - at;
  if (!Number.isFinite(age) || age < -2000 || age > maxAge(kind)) throw new DhanError("Dhan returned a stale or invalid quote timestamp.");
}

function quoteTime(kind: Kind, value: unknown, receipt: number): QuoteTime {
  const hasTimestamp = value !== undefined && value !== null && value !== "";
  const observed = hasTimestamp ? timestamp(value) : receipt;
  assertFresh(kind, observed, receipt);
  return { at: new Date(observed).toISOString(), clock: hasTimestamp ? "exchange" : "observed" };
}

function positive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
}

function bookSide(value: unknown, direction: number): number[][] {
  if (!Array.isArray(value)) throw new DhanError("Dhan returned no market depth for this instrument.");
  const result = [];
  for (const level of value) {
    const { price, quantity } = fields(level) ?? {};
    if (price === 0 && quantity === 0) continue;
    if (!positive(price, 1e10) || !positive(quantity, 1e12)) throw new DhanError("Dhan returned an invalid depth level.");
    result.push([price, quantity]);
  }
  return result.sort((a, b) => direction * (a[0] - b[0]));
}

function snapshot(kind: Kind, time: QuoteTime, rows: number[][]): Snapshot {
  try { validateRows(kind, rows); }
  catch { throw new DhanError(kind === "depth" ? "Dhan returned no valid two-sided depth." : "Dhan returned too few valid IV points."); }
  return { ...time, rows };
}

export async function dhanDepth(credentials: Credentials, symbol: string): Promise<Snapshot> {
  const { segment, id } = instrument(symbol);
  reserve(credentials.clientId, ["marketquote"], 1000);
  const { packet, receipt } = await request(credentials, "/marketfeed/quote", { [segment]: [id] });
  const quote = fields(fields(fields(packet.data)?.[segment])?.[id]);
  const depth = fields(quote?.depth);
  const bids = bookSide(depth?.buy, -1);
  const asks = bookSide(depth?.sell, 1);
  const rows = bids.slice(0, Math.min(5, asks.length)).map(([price, qty], i) => [price, qty, ...asks[i]]);
  return snapshot("depth", quoteTime("depth", quote?.timestamp, receipt), rows);
}

async function chain(credentials: Credentials, segment: string, id: number, expiry: string) {
  const { packet, receipt } = await request(credentials, "/optionchain", { UnderlyingScrip: id, UnderlyingSeg: segment, Expiry: expiry });
  const data = fields(packet.data);
  const oc = fields(data?.oc);
  if (!oc) throw new DhanError("Dhan returned an invalid option chain.");
  return { expiry, oc, spot: data?.last_price, time: quoteTime("iv", data?.timestamp, receipt) };
}

function ivRows(chains: Awaited<ReturnType<typeof chain>>[], side: Side, at: number) {
  const coverage = new Map<number, number>();
  const rows: number[][] = [];
  const spot = chains.map(item => item.spot).find(value => positive(value, 1e10)) ?? 0;
  for (const { expiry, oc } of chains) {
    const days = daysToExpiry(expiry, at);
    if (days < 1 || days > 3650) continue;
    const seen = new Set<number>();
    for (const [key, value] of Object.entries(oc)) {
      const strike = Number(key);
      const iv = fields(fields(value)?.[side])?.implied_volatility;
      if (!/^\d+(?:\.\d+)?$/.test(key) || !positive(strike, 1e10) || !positive(iv, 1000)) continue;
      if (seen.has(strike)) throw new DhanError("Dhan returned duplicate strikes for an expiry.");
      seen.add(strike);
      coverage.set(strike, (coverage.get(strike) ?? 0) + 1);
      rows.push([days, strike, iv]);
    }
  }
  const selected = new Set([...coverage].sort(([a, aCount], [b, bCount]) =>
    bCount - aCount || Math.abs(a - spot) - Math.abs(b - spot) || a - b).slice(0, 60).map(([strike]) => strike));
  return rows.filter(([, strike]) => selected.has(strike)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export async function dhanIV(credentials: Credentials, underlying: string, dates: string[]): Promise<{ ce: Snapshot; pe: Snapshot }> {
  const { segment, id } = instrument(underlying);
  const now = Date.now();
  if (dates.length > 4 || new Set(dates).size !== dates.length || !dates.every(dateOnly)) throw new DhanError("Choose up to four distinct Dhan expiry dates.");
  const active = dates.filter(expiry => {
    const days = daysToExpiry(expiry, now);
    return days >= 1 && days <= 3650;
  }).sort();
  if (active.length < 2) throw new DhanError("Choose at least two future Dhan expiries.");
  reserve(credentials.clientId, active.map(expiry => `chain/${underlying}/${expiry}`), 3000, underlying);
  const results = await Promise.allSettled(active.map(expiry => chain(credentials, segment, id, expiry)));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw (failures.find(result => result.reason instanceof DhanError && result.reason.expired) ?? failures[0]).reason;
  const chains = results.filter(result => result.status === "fulfilled").map(result => result.value);
  const time = chains.map(result => result.time).reduce((a, b) => a.at <= b.at ? a : b);
  const at = Date.parse(time.at);
  assertFresh("iv", at, Date.now());
  return { ce: snapshot("iv", time, ivRows(chains, "ce", at)), pe: snapshot("iv", time, ivRows(chains, "pe", at)) };
}
