/** Turning a stored test into what the connector runs, and what the connector reports back. Pure, unit tested. */
import { z } from "zod";
import { barMinutes } from "@/lib/research/idea";
import { editPlan, ruleLine } from "@/lib/runEdit";

export type StrategySpec = {
  template: string;
  symbol: string;
  params: Record<string, string | number | boolean>;
  bar_minutes: number;
  /** Local session times of the data the test used. */
  session: { tz: string; open: string; close: string };
};

type Run = { id: string; grid?: unknown; dataset: unknown; summary: unknown };
export type Runnable = { ok: true; spec: StrategySpec; label: string } | { ok: false; reason: string };

const FUTURES = /^(cme|cbot|nymex|comex)$/;
/** The full CME day, which is what stored futures bars cover when a test names no hours. */
const GLOBEX = { tz: "America/Chicago", open: "17:00", close: "16:00" };
const HOURS = /^(\d{2}:\d{2})-(\d{2}:\d{2}) (\S+)$/;

/** The rows of a stored test that could be run, numbered from 1. */
export function versions(run: Run): number {
  const rows = (run.summary as { rows?: unknown[] } | null)?.rows;
  return Array.isArray(rows) ? rows.length : 1;
}

/** Exactly the tested rules, or the reason they cannot run on a platform. Nothing is filled in by guessing. */
export function strategyFromRun(run: Run, version = 1): Runnable {
  const no = (reason: string): Runnable => ({ ok: false, reason });
  const rows = (run.summary as { rows?: unknown[] } | null)?.rows;
  const plan = editPlan(run, rows?.length ? version : undefined, false);
  if (!plan) return no("This run has no strategy rules that can be run.");
  if (!plan.template) return no("Strategies written as code cannot run on a platform yet.");
  if (!FUTURES.test(plan.market)) return no("Only tests on US futures can run on a futures platform.");
  const minutes = barMinutes(plan.timeframe);
  if (!minutes || minutes >= 1440) return no("Only bars shorter than a day can run live.");
  const params: StrategySpec["params"] = {};
  for (const [k, v] of Object.entries(plan.params)) {
    if (Array.isArray(v) && v.length !== 1) return no(`Pick one version: ${k} has several values.`);
    params[k] = Array.isArray(v) ? v[0] : v;
  }
  if (params.intraday !== true) return no("Only strategies that close the same day can run: funded accounts must be flat by the close.");
  let session = GLOBEX;
  if (plan.hours) {
    const m = HOURS.exec(plan.hours.trim());
    if (!m) return no(`The test's hours (${plan.hours}) cannot be read.`);
    session = { open: m[1], close: m[2], tz: m[3] };
  }
  const spec: StrategySpec = { template: plan.template, symbol: plan.symbol, params, bar_minutes: minutes, session };
  return { ok: true, spec, label: `${plan.symbol} ${plan.timeframe}: ${ruleLine({ template: plan.template, params: plan.params })}`.slice(0, 200) };
}

const MICROS: Record<string, string> = { MES: "ES", MNQ: "NQ", MYM: "YM", M2K: "RTY", MCL: "CL", MGC: "GC" };

/** The market behind a contract name: "MNQ 03-27" and "MNQH7" are both NQ. Mirrors the connector's root(). */
export function root(instrument: string): string {
  const head = instrument.trim().split(/\s+/)[0];
  const name = /^([A-Z0-9]+?)[FGHJKMNQUVXZ]\d{1,2}$/.exec(head)?.[1] ?? head;
  return MICROS[name] ?? name;
}

/** Point based stops mean nothing on another market, so a test only runs on its own one. */
export function sameMarket(symbol: string, instrument: string): boolean {
  const tested = symbol.replace(/_RAW$/, "");
  return root(instrument) === (MICROS[tested] ?? tested);
}

const num = z.number().finite();
export const checkIn = z.object({
  name: z.string().min(1).max(80),
  platform: z.enum(["ninjatrader", "topstepx", "quantower", "mt5"]),
  account: z.string().min(1).max(80),
  instrument: z.string().min(1).max(40),
  status: z.object({
    /** The tested market a CFD symbol stands for, as the user wrote it in the computer's settings. MetaTrader only. */
    market: z.string().max(12).optional(),
    state: z.enum(["waiting", "starting", "running", "stopping", "halted", "error", "ended"]),
    detail: z.string().max(300).default(""),
    strategy: z.string().max(200).default(""),
    /** The Run press the computer is acting on, so an old report never switches off a new one. */
    revision: z.number().int().min(0).default(0),
    contracts: z.number().int().positive(),
    daily_loss: num.positive(),
    run_from_site: z.boolean(),
    position: z.number().int().default(0),
    day_pnl: num.nullable().default(null),
    fills: z.array(z.object({ ts: num, role: z.string().max(12), side: z.number().int(), qty: z.number().int(), price: num, model: num.nullable() }).strict()).max(20).default([]),
  }).strict(),
}).strict();
export type Status = z.infer<typeof checkIn>["status"];
/** After one of these Run is switched off: starting again takes a new press. */
export const OVER: Status["state"][] = ["halted", "error", "ended"];

/** A computer that has not checked in for this long is shown as not connected. It checks in every few seconds. */
export const CONNECTED_MS = 20_000;
export const connected = (seenAt: Date | null, now = Date.now()) => !!seenAt && now - seenAt.getTime() < CONNECTED_MS;
