import { setTimeout as delay } from "node:timers/promises";
import { growwInstrument, json, need } from "./adapters.mjs";
import { maxAge, readMarket, validExpiry } from "./market-adapters.mjs";
import { breezeFeed, breezeStream } from "./breeze-feed.mjs";
import { createRecording } from "./market-recording.mjs";

function integerSetting(key, fallback, min, max) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Use ${min}–${max} for ${key}`);
  return value;
}

function settings() {
  const kind = need("MARKET_KIND");
  const symbol = need("MARKET_SYMBOL");
  if (kind !== "depth" && kind !== "iv") throw new Error("Use depth or iv for MARKET_KIND");
  const provider = process.env.MARKET_PROVIDER || (kind === "iv" ? "Groww" : need("MARKET_PROVIDER"));
  if (kind === "iv" && provider !== "Groww") throw new Error("Use Groww for live IV");
  if (symbol.length > 150) throw new Error("Use a market symbol of at most 150 characters");
  let expiries;
  if (provider === "Groww") {
    const { side } = growwInstrument(symbol);
    if (kind === "iv") {
      if (!side) throw new Error("Add :CE or :PE to the Groww IV symbol");
      expiries = need("MARKET_EXPIRIES").split(",").map(expiry => expiry.trim());
      if (expiries.length < 2 || expiries.length > 60 || new Set(expiries).size !== expiries.length || !expiries.every(validExpiry)) {
        throw new Error("Use 2–60 distinct YYYY-MM-DD dates for MARKET_EXPIRIES");
      }
    } else if (side) throw new Error("Use EXCHANGE:TRADING_SYMBOL for Groww depth");
    need("GROWW_API_KEY");
    need("GROWW_API_SECRET");
  } else if (provider === "Zerodha") {
    if (!/^[A-Z]+:[A-Za-z0-9|_./&+-]+$/.test(symbol)) throw new Error("Use EXCHANGE:TRADINGSYMBOL for Zerodha depth");
    need("KITE_API_KEY");
    need("KITE_ACCESS_TOKEN");
  } else if (provider === "ICICI Direct") {
    breezeStream(symbol);
    need("BREEZE_KEY");
    if (!process.env.BREEZE_SESSION) need("BREEZE_API_SESSION");
  } else throw new Error("Use Groww, Zerodha or ICICI Direct for MARKET_PROVIDER");

  const levels = kind === "depth" ? integerSetting("MARKET_LEVELS", 5, 1, 50) : undefined;
  const interval = integerSetting("MARKET_INTERVAL_MS", kind === "iv" ? 15_000 : 5_000, kind === "iv" ? 3_000 : 1_000, 2_147_483_647);
  const maxAgeMs = integerSetting("MARKET_MAX_AGE_MS", maxAge[kind], 1, maxAge[kind]);
  const origin = need("LAB_ORIGIN");
  const key = need("LAB_KEY");
  let url;
  try { url = new URL("/api/v1/market", origin); } catch { throw new Error("Use a valid LAB_ORIGIN"); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) {
    throw new Error("Use an HTTPS Trading Labs origin");
  }
  return { kind, provider, symbol, expiries, levels, interval, maxAgeMs, url, key, csv: process.env.MARKET_CSV };
}

async function run(config) {
  const headers = { Authorization: "Bearer " + config.key };
  const record = config.csv ? createRecording(config.csv) : null;
  console.log("Live market feed", config.kind, config.provider);
  if (config.provider === "ICICI Direct") {
    try { config.feed = await breezeFeed(config.symbol); }
    catch (error) { console.error(error.message); process.exitCode = 1; return; }
  }
  let latest;
  let failures = 0;
  while (failures < 5) {
    // Breeze sends a book only when it changes, so silence on an open stream is not a failure.
    const book = config.feed?.();
    if (config.feed?.connected() && (!book || Date.now() - book[1] * 1000 > config.maxAgeMs)) {
      await delay(config.interval);
      continue;
    }
    let writing = false;
    try {
      const snapshot = await readMarket(config);
      if (!latest || snapshot.at > latest) {
        writing = true;
        await json(config.url, headers, JSON.stringify(snapshot), "POST");
        latest = snapshot.at;
        if (record) {
          try { await record(snapshot); }
          catch {
            console.error("Snapshot published, but writing the replay file failed.");
            process.exitCode = 1;
            return;
          }
        }
        console.log(snapshot.at, `${snapshot.rows.length} rows`, snapshot.clock);
      }
      failures = 0;
    } catch {
      console.error(writing ? "Trading Labs rejected the snapshot or is unreachable. Verify the origin, key and clock."
        : "Market snapshot unavailable. Verify the data subscription, instrument, trading hours and clock.");
      failures++;
    }
    if (failures < 5) await delay(config.interval);
  }
  process.exitCode = 1;
}

// The Breeze socket would otherwise keep a stopped runner alive.
const stop = () => { if (process.exitCode) process.exit(); };

let config;
try { config = settings(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
if (config) await run(config);
stop();
