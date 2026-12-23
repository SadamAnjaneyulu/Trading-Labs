/**
 * ICICI Breeze market data for the live options page: the instrument list, daily closes and the shape of the
 * stream messages, as in ICICI's breeze-connect SDK. Reading only: no secret key, so nothing can sign an order.
 */
import { bseCodes } from "./session";
import { inflateRawSync } from "node:zlib";
import type { Level, Quote, Right } from "./types";

export class BreezeFeedError extends Error {}

const MASTERS = [
  "https://directlink.icicidirect.com/NewSecurityMaster/SecurityMaster.zip",
  "https://directlink.icicidirect.com/MotherAppMaster/SecurityMaster.zip",
];
const HISTORY = "https://breezeapi.icicidirect.com/api/v2/historicalcharts";
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** ICICI's short code, its option exchange and the cash exchange of the index or share. */
export function market(code: string): { code: string; options: "NFO" | "BFO"; cash: "NSE" | "BSE" } {
  return bseCodes.has(code) ? { code, options: "BFO", cash: "BSE" } : { code, options: "NFO", cash: "NSE" };
}

// ---------------------------------------------------------------- the instrument list
/** One file out of a zip, found through the central directory at its end. */
export function unzip(zip: Buffer, name: (file: string) => boolean): string {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new BreezeFeedError("ICICI's instrument file is not a zip");
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28), skip = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const file = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (name(file)) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + size);
      return (method === 0 ? body : inflateRawSync(body, { maxOutputLength: 300_000_000 })).toString("utf8");
    }
    at += 46 + nameLength + skip;
  }
  throw new BreezeFeedError("ICICI's instrument file does not have the expected list");
}

export type Contract = { token: string; expiry: string; strike: number; right: Right };

/** "28-Apr-2026" as 2026-04-28, or "" when it is something else. */
export function isoDay(text: string): string {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(text);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
  return month ? `${m![3]}-${String(month).padStart(2, "0")}-${m![1].padStart(2, "0")}` : "";
}

/** The option contracts of one underlying. Columns: token, instrument, short name, series, expiry, strike, type. */
export function readContracts(csv: string, code: string): Contract[] {
  const out: Contract[] = [];
  const wanted = `"${code}"`;
  for (const line of csv.split(/\r?\n/)) {
    if (!line.includes(wanted) && !line.includes(`,${code},`)) continue;
    const cell = line.split(",", 7).map((c) => c.trim().replace(/^"|"$/g, ""));
    const [token, instrument, name, , expiry, strike, type] = cell;
    const day = isoDay(expiry ?? "");
    if (name !== code || !instrument?.startsWith("OPT") || !day || !/^\d+$/.test(token) || (type !== "CE" && type !== "PE")) continue;
    if (!(Number(strike) > 0)) continue;
    out.push({ token, expiry: day, strike: Number(strike), right: type === "CE" ? "C" : "P" });
  }
  return out;
}

// The list is rewritten by ICICI each morning, so one download a day serves every stream of a warm server.
const masters = new Map<string, Promise<string>>();

async function download(exchange: "NFO" | "BFO" | "NSE"): Promise<string> {
  const file = exchange === "NFO" ? /(^|\/)FONSEScripMaster\.txt$/i : exchange === "BFO" ? /(^|\/)FOBSEScripMaster\.txt$/i : /(^|\/)NSEScripMaster\.txt$/i;
  for (const url of MASTERS) {
    try {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
      if (res.ok) return unzip(Buffer.from(await res.arrayBuffer()), (name) => file.test(name));
    } catch (e) {
      console.error("breeze instrument list failed", url, e);
    }
  }
  throw new BreezeFeedError("ICICI's instrument list could not be downloaded.");
}

async function master(options: "NFO" | "BFO" | "NSE", now: Date) {
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const key = `${options}/${day}`;
  for (const old of masters.keys()) if (!old.endsWith(day)) masters.delete(old);
  let text = masters.get(key);
  if (!text) {
    text = download(options);
    masters.set(key, text);
    text.catch(() => masters.delete(key));
  }
  return text;
}

export function futureDates(text: string, code: string, now: Date) {
  const days = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes(code) || !line.includes("FUTIND") && !line.includes("FUTIDX")) continue;
    const [, kind, name, , date] = line.split(",", 5).map(c => c.trim().replace(/^"|"$/g, ""));
    const day = isoDay(date ?? "");
    if (name === code && (kind === "FUTIDX" || kind === "FUTIND") && day && Date.parse(expiryMoment(day)) > now.getTime()) days.add(day);
  }
  return [...days].sort();
}

export async function listedFutures(code: string, now = new Date()) {
  return futureDates(await master(market(code).options, now), code, now);
}

export async function contracts(code: string, now = new Date()): Promise<Contract[]> {
  const found = readContracts(await master(market(code).options, now), code);
  if (!found.length) throw new BreezeFeedError(`ICICI lists no options for ${code}. Use ICICI's short code, such as NIFTY, CNXBAN or RELIND.`);
  return found;
}

/** Index and share options stop trading at 15:30 India time. */
export const expiryMoment = (day: string) => `${day}T15:30:00+05:30`;

/** Expiries still open at `now`, nearest first. */
export function openExpiries(list: Contract[], now = new Date()): string[] {
  return [...new Set(list.map((c) => c.expiry))].filter((d) => Date.parse(expiryMoment(d)) > now.getTime()).sort();
}

/** The `count` strikes each side of `centre`, for one expiry. */
export function nearStrikes(list: Contract[], expiry: string, centre: number, count: number): Contract[] {
  const rows = list.filter((c) => c.expiry === expiry);
  const strikes = [...new Set(rows.map((c) => c.strike))].sort((a, b) => a - b);
  let at = strikes.findIndex((k) => k >= centre);
  if (at < 0) at = strikes.length - 1;
  const kept = new Set(strikes.slice(Math.max(0, at - count), at + count + 1));
  return rows.filter((c) => kept.has(c.strike));
}

/**
 * Where the underlying is now, from put call parity at the strike where call and put are closest in price.
 * Only for choosing which strikes to watch; the forward shown on the page comes from the engine.
 */
export function liveCentre(quotes: Quote[]): number | null {
  const mid = (q: Quote) => (q.bid && q.ask && q.ask >= q.bid ? (q.bid + q.ask) / 2 : null);
  const calls = new Map(quotes.filter((q) => q.right === "C").map((q) => [q.strike, mid(q)]));
  let best: { gap: number; strike: number } | null = null;
  for (const put of quotes) {
    if (put.right !== "P") continue;
    const p = mid(put), c = calls.get(put.strike);
    if (p == null || c == null) continue;
    if (!best || Math.abs(c - p) < Math.abs(best.gap)) best = { gap: c - p, strike: put.strike };
  }
  return best ? best.strike + best.gap : null;
}

/** True when the underlying is more than `count` strikes away from the centre being watched. */
export function movedPast(list: Contract[], expiry: string, from: number, to: number, count: number): boolean {
  const lo = Math.min(from, to), hi = Math.max(from, to);
  return new Set(list.filter((c) => c.expiry === expiry && c.strike > lo && c.strike <= hi).map((c) => c.strike)).size > count;
}

// ---------------------------------------------------------------- NSE shares
/** ICICI's short code, the NSE symbol, the company name and the stream token of one share or index. */
export type Share = { code: string; symbol: string; name: string; token: string };

const SHARE_SERIES = new Set(["EQ", "BE", "BZ", "SM", "ST"]);

/** Splits one line of the master file. Company names can hold commas inside quotes. */
const cells = (line: string) => [...line.matchAll(/\s*(?:"([^"]*)"|([^,]*))\s*(?:,|$)/g)].map((m) => (m[1] ?? m[2] ?? "").trim());

export function readShares(csv: string): Share[] {
  const [head, ...lines] = csv.split(/\r?\n/);
  const names = cells(head ?? "");
  const [token, code, series, name, symbol] = ["Token", "ShortName", "Series", "CompanyName", "ExchangeCode"].map((n) => names.indexOf(n));
  if ([token, code, series, name, symbol].includes(-1)) throw new BreezeFeedError("ICICI's share list is not in the expected form.");
  const out: Share[] = [];
  for (const line of lines) {
    const row = cells(line);
    if (!SHARE_SERIES.has(row[series]) || !/^[A-Z0-9&-]{1,20}$/.test(row[code] ?? "") || !/^\d+$/.test(row[token] ?? "")) continue;
    out.push({ token: row[token], code: row[code], name: row[name] || row[code], symbol: row[symbol] || row[code] });
  }
  return out;
}

/** Best matches first: the exact symbol or code, then what starts with the text, then what contains it. */
export function searchShares(list: Share[], text: string, limit = 12): Share[] {
  const q = text.trim().toUpperCase().replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const bare = q.split(" ").join("");
  const score = (s: Share) => {
    const name = s.name.toUpperCase();
    if (s.symbol === bare || s.code === bare) return 0;
    if (s.symbol.startsWith(bare)) return 1;
    if (name.startsWith(q)) return 2;
    const parts = name.split(/[\s.&()-]+/);
    if (q.split(" ").every((w) => parts.some((part) => part.startsWith(w)))) return 3;
    return name.includes(q) || s.symbol.includes(bare) ? 4 : -1;
  };
  return list.map((s) => [score(s), s] as const).filter(([n]) => n >= 0)
    .sort(([a, x], [b, y]) => a - b || x.name.length - y.name.length || x.symbol.localeCompare(y.symbol))
    .slice(0, limit).map(([, s]) => s);
}

let shareList: { day: string; list: Promise<Share[]> } | undefined;

export function shares(now = new Date()): Promise<Share[]> {
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  if (shareList?.day !== day) {
    const list = master("NSE", now).then(readShares);
    shareList = { day, list };
    list.catch(() => { shareList = undefined; });
  }
  return shareList.list;
}

// ---------------------------------------------------------------- stream messages
/** Stream name: exchange number, 1 for the quote or 2 for the five level book, then the token. */
export const streamName = (exchange: "NFO" | "BFO", kind: "quote" | "depth", token: string) =>
  `${exchange === "BFO" ? "8" : "4"}.${kind === "quote" ? 1 : 2}!${token}`;

const positive = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
const size = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };
const change = (v: unknown) => { const n = Number(v); return v !== "" && v != null && Number.isFinite(n) ? n : undefined; };

/** Applies one stream message to the quote it belongs to. False when it is not in a shape we know. */
export function applyMessage(quote: Quote, message: unknown[]): boolean {
  const [name, , levels] = message as [string, unknown, unknown];
  const [exchange, kind] = String(name).split("!")[0].split(".");
  if (kind === "2") {
    if (!Array.isArray(levels)) return false;
    const [ask, askSize] = exchange === "8" ? [3, 4] : [4, 5];
    const depth: Level[] = [];
    for (const level of levels as unknown[][]) {
      const row: Level = [Number(level[0]), Number(level[1]), Number(level[ask]), Number(level[askSize])];
      if (row.every((v) => Number.isFinite(v) && v >= 0) && (row[1] > 0 || row[3] > 0)) depth.push(row);
    }
    quote.depth = depth.slice(0, 5);
    if (!depth.length) {
      delete quote.bid;
      delete quote.ask;
      delete quote.bid_size;
      delete quote.ask_size;
    } else {
      quote.bid = positive(depth[0][0]);
      quote.ask = positive(depth[0][2]);
      quote.bid_size = depth[0][1];
      quote.ask_size = depth[0][3];
    }
    return true;
  }
  // A quote: open, last, high, low, change, bid, bid size, ask, ask size, ... then open interest on derivatives.
  if (kind !== "1" || message.length < 21) return false;
  quote.ltp = positive(message[2]);
  quote.bid = positive(message[6]);
  quote.bid_size = size(message[7]);
  quote.ask = positive(message[8]);
  quote.ask_size = size(message[9]);
  if (message.length >= 23) {
    // Positions as ICICI's SDK names them: OI, CHNGOI, ttq, and last of all the previous close.
    quote.oi = size(message[12]);
    quote.oi_change = change(message[13]);
    quote.volume = size(message[14]);
    quote.prev = positive(message[22]);
  } else {
    // A share: traded quantity, then all buyers' and all sellers' waiting quantity, as in ICICI's SDK.
    quote.volume = size(message[12]);
    quote.total_buy = size(message[13]);
    quote.total_sell = size(message[14]);
  }
  return true;
}

// ---------------------------------------------------------------- daily closes
/** Completed days only: today's bar is still moving while the market is open. */
export function readCloses(rows: { datetime?: string; close?: unknown }[], now = new Date()) {
  const today = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const byDay = new Map<string, number>();
  for (const row of rows) {
    const day = String(row.datetime ?? "").slice(0, 10), close = positive(row.close);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < today && close) byDay.set(day, close);
  }
  const days = [...byDay.keys()].sort();
  return { closes: days.map((d) => byDay.get(d)!), first: days[0] ?? "", last: days.at(-1) ?? "" };
}

export async function dailyCloses(code: string, login: { appKey: string; sessionToken: string }, now = new Date()) {
  const from = new Date(now.getTime() - 1430 * 86_400_000);      // under Breeze's 1,000 bars a call
  const params = new URLSearchParams({
    interval: "1day", from_date: from.toISOString().slice(0, 10) + "T00:00:00.000Z",
    to_date: now.toISOString().slice(0, 10) + "T23:59:59.000Z",
    stock_code: code, exch_code: market(code).cash, product_type: "cash",
  });
  let packet: { Success?: { datetime?: string; close?: unknown }[]; Error?: unknown };
  try {
    const res = await fetch(`${HISTORY}?${params}`, {
      headers: { "Content-Type": "application/json", "X-SessionToken": login.sessionToken, apikey: login.appKey },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    packet = await res.json();
  } catch {
    throw new BreezeFeedError("ICICI did not answer the request for daily prices.");
  }
  if (!Array.isArray(packet?.Success)) throw new BreezeFeedError(`ICICI sent no daily prices${packet?.Error ? `: ${String(packet.Error).slice(0, 120)}` : "."}`);
  return { ...readCloses(packet.Success, now), source: "ICICI Breeze daily bars" };
}
