import { createHash } from "node:crypto";
import { request as secureRequest } from "node:https";
import { request as localRequest } from "node:http";

export function need(key) {
  const v = process.env[key];
  if (!v) throw new Error("Missing " + key);
  return v;
}

// Breeze requires a GET with a JSON body. Never follow redirects with authentication headers.
export function json(url, headers, body = "", method = "GET") {
  return new Promise((resolve, reject) => {
    const request = url instanceof URL && url.hostname === "127.0.0.1" && url.protocol === "http:" ? localRequest : secureRequest;
    const req = request(url, { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}) },
      signal: AbortSignal.timeout(9000) }, res => {
      let raw = "";
      res.on("data", data => { raw += data; if (raw.length > 1000000) req.destroy(new Error("Response too large")); });
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error("HTTP " + res.statusCode));
        try { resolve(JSON.parse(raw)); } catch { reject(new Error("Invalid JSON")); }
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

export function indiaTime(value) {
  const match = /^(\d\d)-(\w{3})-(\d{4}) (\d\d:\d\d:\d\d)$/.exec(value);
  if (match) {
    const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(match[2].toLowerCase()) + 1;
    value = match[3] + "-" + String(month).padStart(2, "0") + "-" + match[1] + " " + match[4];
  }
  if (!/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(value)) throw new Error("Unrecognized exchange time");
  return new Date(value.replace(" ", "T") + "+05:30").toISOString();
}

const GROWW = "https://api.groww.in/v1/";
let growwSession;

/** Groww trading symbols: a dated name ending in FUT, CE or PE is a contract, anything else a share. */
export function growwInstrument(symbol) {
  const match = /^(NSE|BSE):([A-Z0-9][A-Z0-9&_-]*)(?::(CE|PE))?$/.exec(symbol);
  if (!match) throw new Error("Use the Groww exchange and trading symbol, such as NSE:RELIANCE");
  const [, exchange, name, side] = match;
  return { exchange, name, side, segment: /\d.*(?:FUT|CE|PE)$/.test(name) ? "FNO" : "CASH" };
}

// One login lasts until 06:00 IST and Groww allows 150 a day, so every request shares it.
function growwLogin(call) {
  if (growwSession && growwSession.endsAt > Date.now()) return growwSession.token;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const checksum = createHash("sha256").update(need("GROWW_API_SECRET") + timestamp).digest("hex");
  const day = 86_400_000, ends = 30 * 60_000;      // 06:00 IST is 00:30 UTC
  const token = call(GROWW + "token/api/access", { Authorization: "Bearer " + need("GROWW_API_KEY"), Accept: "application/json" },
    JSON.stringify({ key_type: "approval", checksum, timestamp }), "POST").then(reply => {
    const value = reply?.token ?? reply?.payload?.token;
    if (!value) throw new Error("Groww refused the login. Approve the API key for today.");
    return value;
  });
  const session = growwSession = { token, endsAt: Math.floor((Date.now() - ends) / day) * day + day + ends };
  token.catch(() => { if (growwSession === session) growwSession = undefined; });
  return token;
}

export async function growwRead(path, params, call = json) {
  const token = await growwLogin(call);
  const session = growwSession;
  try {
    const packet = await call(GROWW + path + "?" + new URLSearchParams(params),
      { Authorization: "Bearer " + token, Accept: "application/json", "X-API-VERSION": "1.0" });
    if (packet?.status !== "SUCCESS" || !packet.payload) throw new Error("Groww returned no market data");
    return packet.payload;
  } catch (error) {
    if (/HTTP 40[13]/.test(error.message) && growwSession === session) growwSession = undefined;
    throw error;
  }
}

export function depthQuoteRow(provider, symbol, packet) {
  if (provider === "Zerodha") return packet?.data?.[symbol];
  return packet;
}

export function requestDepthQuote(provider, symbol, call = json) {
  if (provider === "Groww") {
    const { exchange, segment, name } = growwInstrument(symbol);
    return growwRead("live-data/quote", { exchange, segment, trading_symbol: name }, call);
  }
  if (provider === "Zerodha") {
    return call("https://api.kite.trade/quote?i=" + encodeURIComponent(symbol),
      { "X-Kite-Version": "3", Authorization: "token " + need("KITE_API_KEY") + ":" + need("KITE_ACCESS_TOKEN") });
  }
  throw new Error("Unknown depth provider");
}

export function normalize(provider, symbol, packet) {
  let bid, ask, at;
  if (provider === "ProjectX") {
    if (packet.contractId !== symbol) throw new Error("Wrong contract");
    ({ bestBid: bid, bestAsk: ask, lastUpdated: at } = packet.data);
    at ??= packet.data.timestamp;
    if (!/(Z|[+-]\d\d:\d\d)$/.test(at)) throw new Error("Missing quote timezone");
    at = new Date(at).toISOString();
  } else if (provider === "ICICI Direct") {
    const [exchange, code] = symbol.split("|");
    if (packet.Success?.length !== 1) throw new Error("Expected one Breeze quote");
    const row = packet.Success[0];
    if (row.stock_code !== code || row.exchange_code !== exchange) throw new Error("Instrument mismatch");
    bid = row.best_bid_price; ask = row.best_offer_price; at = indiaTime(row.ltt);
  } else {
    const row = depthQuoteRow(provider, symbol, packet);
    bid = row.depth.buy[0].price;
    ask = row.depth.sell[0].price;
    if (provider === "Zerodha") at = indiaTime(row.timestamp);
    else {
      if (!(row.last_trade_time > 0)) throw new Error("Missing last trade time");
      at = new Date(row.last_trade_time).toISOString();
    }
  }
  bid = Number(bid); ask = Number(ask);
  if (!(bid > 0 && Number.isFinite(ask) && ask >= bid)) throw new Error("No valid two-sided quote");
  return { bid, ask, at };
}

export async function poll(provider, symbol, call = json) {
  let packet;
  if (provider === "Groww" || provider === "Zerodha") {
    packet = await requestDepthQuote(provider, symbol, call);
  } else if (provider === "ICICI Direct") {
    const [exchange_code, stock_code, product_type, expiry_date, right, strike_price] = symbol.split("|");
    if (!exchange_code || !stock_code || !product_type) throw new Error("Missing Breeze instrument fields");
    const body = JSON.stringify({ stock_code, exchange_code, product_type, expiry_date, right, strike_price });
    const date = new Date().toISOString().slice(0, 19) + ".000Z";
    const checksum = createHash("sha256").update(date + body + need("BREEZE_SECRET")).digest("hex");
    packet = await call("https://api.icicidirect.com/breezeapi/api/v1/quotes", {
      "X-AppKey": need("BREEZE_KEY"), "X-SessionToken": need("BREEZE_SESSION"), "X-Timestamp": date, "X-Checksum": "token " + checksum,
    }, body);
  } else throw new Error("Unknown snapshot provider");
  return normalize(provider, symbol, packet);
}
