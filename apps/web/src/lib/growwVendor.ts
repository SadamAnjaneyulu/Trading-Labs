import "server-only";
import { createHash } from "node:crypto";
import { validateRows, type Kind } from "./market";
import { totpCode } from "./totp";

/** Read-only calls to Groww's trading API. Nothing here can place an order. */
/** With `totp`, the key is Groww's TOTP token and the secret is its authenticator secret. */
export type Credentials = { apiKey: string; secret: string; totp?: boolean };
export type Session = { token: string; endsAt: Date };
type Fields = Record<string, unknown>;
// Groww's quote carries the last trade time but no time for the book itself, so the clock is always ours.
export type Snapshot = { at: string; clock: "observed"; rows: number[][] };
type Side = "CE" | "PE";

export class GrowwError extends Error {
  /** `login` marks answers that a fresh, approved login could fix. */
  constructor(message: string, readonly login = false) {
    super(message);
    this.name = "GrowwError";
  }
}

const API = "https://api.groww.in/v1";
const INSTRUMENTS = "https://growwapi-assets.groww.in/instruments/instrument.csv";
const dayMs = 86_400_000;
const indiaOffsetMs = 330 * 60_000;
export const APPROVE = "Groww refused the login. Approve the API key for today on Groww's API keys page and check that your trading API plan is active.";

function fields(value: unknown): Fields | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

async function call(url: string, init: RequestInit): Promise<Fields> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
  } catch {
    throw new GrowwError("Groww is unreachable or the request timed out.");
  }
  const packet = fields(await response.json().catch(() => undefined));
  const code = String(fields(packet?.error)?.code ?? "");
  if (response.status === 401 || response.status === 403 || code === "GA005") throw new GrowwError(APPROVE, true);
  if (response.status === 429) throw new GrowwError("Groww's request limit was reached. Retrying.");
  if (code === "GA001" || code === "GA004" || response.status === 400 || response.status === 404) throw new GrowwError("Groww does not know this instrument.");
  if (!response.ok || !packet) throw new GrowwError("Groww did not return usable data.");
  return packet;
}

/** Groww ends every login at 06:00 IST. */
export function sessionEnd(now: Date): Date {
  const end = new Date(now);
  end.setUTCHours(0, 30, 0, 0);
  if (end <= now) end.setUTCDate(end.getUTCDate() + 1);
  return end;
}

export async function login({ apiKey, secret, totp }: Credentials): Promise<Session> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  let proof;
  try {
    proof = totp ? { key_type: "totp", totp: totpCode(secret) }
      : { key_type: "approval", timestamp, checksum: createHash("sha256").update(secret + timestamp).digest("hex") };
  } catch {
    throw new GrowwError("The TOTP secret is not valid. Copy it again from Groww's API keys page.", true);
  }
  let packet;
  try {
    packet = await call(`${API}/token/api/access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(proof),
    });
  } catch (e) {
    // A refused login can come back as a bad request too.
    throw e instanceof GrowwError && e.message.includes("instrument") ? new GrowwError(APPROVE, true) : e;
  }
  const token = packet.token ?? fields(packet.payload)?.token;
  if (typeof token !== "string" || !token) throw new GrowwError(APPROVE, true);
  return { token, endsAt: sessionEnd(new Date()) };
}

async function read(token: string, path: string, params: Record<string, string>): Promise<Fields> {
  const packet = await call(`${API}/${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "X-API-VERSION": "1.0" },
  });
  const payload = fields(packet.payload);
  if (packet.status !== "SUCCESS" || !payload) throw new GrowwError("Groww did not return usable data.");
  return payload;
}

function parts(symbol: string) {
  const match = /^(NSE|BSE):([A-Z0-9][A-Z0-9&_-]{0,49})$/.exec(symbol);
  if (!match) throw new GrowwError("Use the exchange and trading symbol, such as NSE:RELIANCE.");
  return { exchange: match[1], name: match[2] };
}

// ---------------------------------------------------------------- instrument list
function cells(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2] ?? "");
}

export type Listing = { segment: string | null; expiries: string[] };

/** What Groww's public instrument list says about a depth symbol and an option underlying. */
export function readListing(csv: string, depth: string | null, underlying: string | null, now: Date): Listing {
  const today = indiaDay(now.getTime());
  const lines = csv.split(/\r?\n/);
  const head = cells(lines[0].replace(/^\uFEFF/, ""));
  const at = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new GrowwError("Groww's instrument list has changed its columns.");
    return i;
  };
  const [exchange, symbol, type, segment, parent, expiry] =
    ["exchange", "trading_symbol", "instrument_type", "segment", "underlying_symbol", "expiry_date"].map(at);
  const want = depth && parts(depth), chain = underlying && parts(underlying);
  const dates = new Set<string>();
  let found: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!(want && line.includes(want.name)) && !(chain && line.includes(chain.name))) continue;
    const row = cells(line);
    if (want && row[exchange] === want.exchange && row[symbol] === want.name) {
      if (row[type] === "IDX") throw new GrowwError("An index has no order book. Use its future, or a stock.");
      found = row[segment];
    }
    if (chain && row[exchange] === chain.exchange && row[segment] === "FNO" && row[parent] === chain.name
      && (row[type] === "CE" || row[type] === "PE") && dateOnly(row[expiry]) && row[expiry] > today) dates.add(row[expiry]);
  }
  return { segment: found, expiries: [...dates].sort().slice(0, 4) };
}

export async function listing(depth: string | null, underlying: string | null): Promise<Listing> {
  let csv: string;
  try {
    const response = await fetch(INSTRUMENTS, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error();
    csv = await response.text();
  } catch {
    throw new GrowwError("Groww's instrument list could not be downloaded.");
  }
  const found = readListing(csv, depth, underlying, new Date());
  if (depth && !found.segment) throw new GrowwError(`Groww does not list ${depth}. Expired contracts have to be replaced with the current one.`);
  if (underlying && found.expiries.length < 2) throw new GrowwError(`${underlying} needs two or more future option expiries on Groww.`);
  return found;
}

// ---------------------------------------------------------------- snapshots
function dateOnly(value: string): boolean {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
const indiaDay = (at: number) => new Date(at + indiaOffsetMs).toISOString().slice(0, 10);
const daysToExpiry = (expiry: string, at: number) => (Date.parse(expiry) - Date.parse(indiaDay(at))) / dayMs;

function positive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
}

function bookSide(value: unknown, direction: number): number[][] {
  if (!Array.isArray(value)) throw new GrowwError("Groww returned no market depth for this instrument.");
  const result = [];
  for (const level of value) {
    const { price, quantity } = fields(level) ?? {};
    if (!price || !quantity) continue;                      // an empty level
    if (!positive(price, 1e10) || !positive(quantity, 1e12)) throw new GrowwError("Groww returned an invalid depth level.");
    result.push([price, quantity]);
  }
  return result.sort((a, b) => direction * (a[0] - b[0]));
}

function snapshot(kind: Kind, at: number, rows: number[][]): Snapshot {
  try { validateRows(kind, rows); }
  catch { throw new GrowwError(kind === "depth" ? "Groww returned no two-sided order book. The market may be closed." : "Groww returned too few IV points."); }
  return { at: new Date(at).toISOString(), clock: "observed", rows };
}

/** Futures and options end in FUT, CE or PE after a dated name; everything else is a share. */
export const segmentOf = (name: string) => /\d.*(?:FUT|CE|PE)$/.test(name) ? "FNO" : "CASH";

export async function growwDepth(token: string, symbol: string): Promise<Snapshot> {
  const { exchange, name } = parts(symbol);
  const quote = await read(token, "live-data/quote", { exchange, segment: segmentOf(name), trading_symbol: name });
  const at = Date.now();
  const depth = fields(quote.depth);
  const bids = bookSide(depth?.buy, -1), asks = bookSide(depth?.sell, 1);
  return snapshot("depth", at, bids.slice(0, Math.min(5, asks.length)).map(([price, qty], i) => [price, qty, ...asks[i]]));
}

type Chain = { expiry: string; strikes: Fields; spot: unknown; at: number };

function ivRows(chains: Chain[], side: Side, at: number) {
  const coverage = new Map<number, number>();
  const rows: number[][] = [];
  const spot = chains.map((c) => c.spot).find((v) => positive(v, 1e10)) ?? 0;
  for (const { expiry, strikes } of chains) {
    const days = daysToExpiry(expiry, at);
    if (days < 1) continue;
    for (const [key, value] of Object.entries(strikes)) {
      const strike = Number(key);
      // Groww reports zero for strikes that have not traded.
      const iv = fields(fields(fields(value)?.[side])?.greeks)?.iv;
      if (!positive(strike, 1e10) || !positive(iv, 1000)) continue;
      coverage.set(strike, (coverage.get(strike) ?? 0) + 1);
      rows.push([days, strike, iv]);
    }
  }
  const selected = new Set([...coverage].sort(([a, aCount], [b, bCount]) =>
    bCount - aCount || Math.abs(a - spot) - Math.abs(b - spot) || a - b).slice(0, 60).map(([strike]) => strike));
  return rows.filter(([, strike]) => selected.has(strike)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export async function growwIV(token: string, underlying: string, dates: string[]): Promise<{ ce: Snapshot; pe: Snapshot }> {
  const { exchange, name } = parts(underlying);
  const now = Date.now();
  const active = dates.filter((d) => daysToExpiry(d, now) >= 1);
  if (active.length < 2 || active.length > 4) throw new GrowwError("Options IV needs two to four future expiries.");
  const chains = await Promise.all(active.map(async (expiry): Promise<Chain> => {
    const payload = await read(token, `option-chain/exchange/${exchange}/underlying/${encodeURIComponent(name)}`, { expiry_date: expiry });
    const strikes = fields(payload.strikes);
    if (!strikes) throw new GrowwError("Groww returned an invalid option chain.");
    return { expiry, strikes, spot: payload.underlying_ltp, at: Date.now() };
  }));
  const at = Math.min(...chains.map((c) => c.at));
  return { ce: snapshot("iv", at, ivRows(chains, "CE", at)), pe: snapshot("iv", at, ivRows(chains, "PE", at)) };
}
