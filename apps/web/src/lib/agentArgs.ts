/**
 * What a model sent for a tool, put the way the desk reads it: unused settings sent as null are left out, an index or
 * coin gets its stored name, and a study by the clock gets the slot length the user named. Used by the chat and the
 * model test alike. Pure.
 */
import { instrumentOf } from "./draft";
import { barMinutes } from "./research/idea";
import { slotSaid } from "./studyAsk";

type Bag = Record<string, unknown>;
const isBag = (x: unknown): x is Bag => typeof x === "object" && x !== null && !Array.isArray(x);

/** Null is a value here: it turns a gate off. */
const NULL_MEANS = new Set(["set_gates"]);
/** Names people and models use that the desk stores under another one. */
const NICKNAME = /^((nse|bse)[\s/]+)?(nifty[\s_-]*50|nifty[\s_-]*bank|bank[\s_-]+nifty|(nifty|banknifty|sensex)|bse[\s_-]*sensex)$|^(btc|eth|sol|bnb|xrp)$/i;

const withoutNulls = (x: unknown): unknown => (isBag(x) ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null).map(([k, v]) => [k, withoutNulls(v)])) : x);

function storedName(a: Bag, market: string, symbol: string): Bag {
  const name = a[symbol];
  if (typeof name !== "string" || !NICKNAME.test(name.trim())) return a;
  const on = instrumentOf(name)!;
  // A perpetual keeps its own market.
  return { ...a, [symbol]: on.symbol, [market]: on.market === "binance" && /^binance/i.test(String(a[market])) ? a[market] : on.market };
}

export function cleanArgs(name: string, args: unknown, latest: string): unknown {
  if (!isBag(args) || NULL_MEANS.has(name)) return args;
  let a = withoutNulls(args) as Bag;
  if (name === "submit_job") return { ...a, args: cleanArgs(String(a.tool), a.args, latest) };
  if ("symbol" in a) a = storedName(a, "market", "symbol");
  if ("other_symbol" in a) a = storedName(a, "other_market", "other_symbol");
  const slot = name === "time_of_day_profile" && a.group !== "weekday" ? slotSaid(latest) : null;
  if (slot && a.bucket_minutes !== slot) {
    a = { ...a, bucket_minutes: slot };
    // Bars longer than the slot cannot fill it.
    if ((barMinutes(String(a.timeframe ?? "")) ?? 0) > slot) a.timeframe = `${slot}m`;
    if (Number(a.resample_minutes) > slot) delete a.resample_minutes;
  }
  return a;
}
