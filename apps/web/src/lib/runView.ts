/** What the run page says about a stored run, worked out from its stored numbers. Pure. */
import { checksVerdict } from "@/lib/checks";
import type { ChecksResult } from "@/lib/engine";
import type { GateThresholds } from "@/lib/constants";

export const TEMPLATE_NAMES: Record<string, string> = {
  opening_range_breakout: "Opening range breakout", gap: "Gap", ma_cross: "Moving average cross", rsi_reversion: "RSI reversion", time_slot: "Fixed time of day", band_fade: "Band fade",
  ai_code: "AI written code",
};

/** The stored name with the rule in words. */
export const runTitle = (label: string) => label.replace(/: (\w+) on /, (all, t: string) => (TEMPLATE_NAMES[t] ? `: ${TEMPLATE_NAMES[t]} on ` : all)) || "Stored run";

type Seven = { total_trades: number; sharpe: number | null; return_pct: number | null };
type Row = {
  metrics?: Seven; in_sample?: Seven; out_of_sample?: Seven; dsr?: number | null;
  cost_stress?: { extra_cost_per_trade: number; in_sample: Seven; out_of_sample: Seven }[];
};
type Summary = {
  kind?: string; rows?: Row[]; pbo?: { pbo?: number } | null;
  walk_forward?: { efficiency?: { wfe: number | null } | null } | null; oos_looks_before?: number;
};

const loses = (m: Seven | undefined) => (m?.return_pct ?? 0) < 0;

function count(rows: (Seven | undefined)[]): string {
  const n = rows.length, k = rows.filter(loses).length;
  if (n === 1) return k ? "this version loses money" : "this version does not lose money";
  if (k === n) return `all ${n} versions lose money`;
  return k ? `${k} of ${n} versions ${k === 1 ? "loses" : "lose"} money` : `none of the ${n} versions loses money`;
}

const sentence = (t: string) => `${t[0].toUpperCase()}${t.slice(1)}.`;

type ConditionSummary = { tests: number; rows: { horizon: number | "close"; excess_pct: number | null; p_adjusted?: number | null; lead: boolean }[] };

export const horizonName = (h: number | "close") => (h === "close" ? "to the close" : `${h} bar${h === 1 ? "" : "s"} on`);

/** One line on a condition study: which horizons stand out after allowing for every try, or that none do. */
export function conditionVerdict(s: ConditionSummary): { bad: boolean; text: string } {
  const leads = (s.rows ?? []).filter((r) => r.lead);
  if (!leads.length) {
    const tries = `after ${s.tests} ${s.tests === 1 ? "try" : "tries"}`;
    const split = (s.rows ?? []).some((r) => r.p_adjusted != null && r.p_adjusted < 0.05);
    return { bad: true, text: split ? `No lead: a difference larger than luck ${tries} does not show in both halves of the days.` : `Nothing here is more than luck would give ${tries}.` };
  }
  return { bad: false, text: `A lead, not yet a strategy: the move ${leads.map((r) => `${horizonName(r.horizon)} is ${(r.excess_pct ?? 0) > 0 ? "higher" : "lower"} than usual`).join(", ")}.` };
}

/** A stock exam's one line. It never speaks for the instrument the idea was built on. */
export function stockVerdict(r: { status: "pass" | "fail"; rows?: unknown[]; metrics: { total_trades: number } }): { bad: boolean; text: string } {
  const n = r.rows?.length ?? 50;
  return r.status === "pass"
    ? { bad: false, text: `Passed on ${n} stocks: the idea works on stocks. This is not a pass on the instrument it was built on.` }
    : { bad: true, text: r.metrics.total_trades ? `Failed on ${n} stocks: it did not make money after costs by more than luck would.` : `Failed on ${n} stocks: the rule made no trade.` };
}

/** One factual line. It counts losing versions and never ranks them or calls one good. */
export function verdict(summary: unknown): { bad: boolean; text: string } | null {
  const s = (summary ?? {}) as Summary;
  if (s.kind === "chat_read") return { bad: false, text: "The agent read these days in a chat." };
  if (s.kind === "checks") return checksVerdict(summary as ChecksResult);
  if (s.kind === "stock_exam") return stockVerdict(summary as Parameters<typeof stockVerdict>[0]);
  if (s.kind === "events") return conditionVerdict(summary as unknown as ConditionSummary);
  const rows = s.rows ?? [];
  if (!rows.length) return null;
  const split = rows.every((r) => r.in_sample && r.out_of_sample);
  if (!split && !rows.every((r) => r.metrics)) return null;
  const main = rows.map((r) => (split ? r.in_sample : r.metrics));
  const all = split ? [...main, ...rows.map((r) => r.out_of_sample)] : main;
  if (all.every((m) => !m?.total_trades)) return { bad: true, text: "No version made a trade." };
  if (!split) return { bad: main.every(loses), text: `${sentence(count(main))} Out of sample has not been run.` };
  const oos = rows.map((r) => r.out_of_sample);
  const second = rows.length === 1 ? (loses(oos[0]) ? "it loses money" : "it does not lose money") : count(oos);
  return { bad: main.every(loses) || oos.every(loses), text: `In sample ${count(main)}. Out of sample ${second}.` };
}

export type Check = { label: string; value: string; state: "pass" | "fail" | "not run" | "first look" | "your call" | "no limit" | "no value" };

function graded(name: string, x: number | null | undefined, limit: number | null | undefined, dir: "least" | "most", unit = ""): Check {
  const label = limit == null ? name : `${name} at ${dir} ${limit}${unit}`;
  if (x == null) return { label, value: "", state: "not run" };
  const state = limit == null ? "no limit" : (dir === "least" ? x >= limit : x <= limit) ? "pass" : "fail";
  return { label, value: x.toFixed(3), state };
}

const two = (x: number | null) => (x == null ? "n/a" : x.toFixed(2));

/** The checks for one combination (counted from 1), against the user's own gate limits. */
export function checkRows(summary: unknown, combination: number, limits: GateThresholds): Check[] {
  const s = (summary ?? {}) as Summary;
  const row = s.rows?.[combination - 1];
  const oos = row?.out_of_sample;
  const looks = s.oos_looks_before ?? 0;
  const stress = row?.cost_stress ?? [];
  const walk = oos ? s.walk_forward : null;
  const wfe = graded("Walk forward efficiency", walk?.efficiency?.wfe, limits.wfe, "least");
  return [
    graded("Deflated Sharpe", row?.dsr, limits.dsr, "least"),
    graded("Probability of overfitting", oos ? s.pbo?.pbo : null, limits.pbo, "most"),
    // The engine gives no ratio when training did not make money, or no fold could be tested. It still ran.
    walk && walk.efficiency?.wfe == null
      ? { ...wfe, state: "no value", value: walk.efficiency ? "n/a, the chosen versions lost money or broke even on their training windows" : "n/a, no version traded in any training window" }
      : wfe,
    graded("Null percentile", null, limits.null, "least", "%"),
    graded("Top 5 trades share", null, limits.top5, "most", "%"),
    !oos ? { label: "Out of sample", value: "", state: "not run" }
      : looks > 0 ? { label: "Out of sample", value: `looked at ${looks} time${looks === 1 ? "" : "s"} before`, state: "fail" }
      : { label: "Out of sample", value: `Sharpe ${two(oos.sharpe)}, return ${two(oos.return_pct)}%`, state: "first look" },
    stress.length
      ? { label: "Cost and slippage stress", value: stress.map((c) => `+${c.extra_cost_per_trade}: in sample Sharpe ${two(c.in_sample.sharpe)}, out of sample ${two(c.out_of_sample.sharpe)}`).join("; "), state: "your call" }
      : { label: "Cost and slippage stress", value: "", state: "not run" },
  ];
}

export function monthlyReturns(trades: { exit_ts: string; pnl: number }[], capital: number): { month: string; pct: number }[] {
  const sum = new Map<string, number>();
  for (const t of trades) sum.set(t.exit_ts.slice(0, 7), (sum.get(t.exit_ts.slice(0, 7)) ?? 0) + t.pnl);
  return [...sum].sort(([a], [b]) => a.localeCompare(b)).map(([month, pnl]) => ({ month, pct: (pnl / capital) * 100 }));
}

/** Whether a rebuilt result is the stored one: same trade count, Sharpe and return. */
export function sameResult(stored: Seven, rebuilt: Seven): boolean {
  const near = (a: number | null, b: number | null) => (a == null || b == null ? a == b : Math.abs(a - b) < 1e-6);
  return stored.total_trades === rebuilt.total_trades && near(stored.sharpe, rebuilt.sharpe) && near(stored.return_pct, rebuilt.return_pct);
}

export type Glance = {
  sharpe: number | null; profit_factor: number | null; profit_factor_infinite?: boolean; max_drawdown_pct: number | null; total_trades: number;
  /** The figures cover only the in sample days, because the run also has out of sample ones. */
  inSample?: boolean;
  /** Tests passed out of those there are, for a run of the gated tests. */
  passed?: number; steps?: number; failed?: boolean;
  /** Running profit at up to 48 points, for a small line. */
  line?: number[];
};

/** The figures a list shows for a run of one version. A search has many versions, so it has none: showing one would be picking it. */
export function glance(summary: unknown): Glance | null {
  type Full = Seven & { profit_factor?: number | null; profit_factor_infinite?: boolean; max_drawdown_pct?: number | null };
  const s = (summary ?? {}) as Summary & { metrics?: Full; report?: { metrics?: Full }; steps?: { status: string }[]; curve?: { pnl: number }[] };
  const one = s.kind !== "stock_exam" && s.rows?.length === 1 ? s.rows[0] : null, whole = s.kind === "checks" || s.kind === "stock_exam";
  const m = (s.kind === "stock_exam" ? s.metrics : s.kind === "checks" ? s.report?.metrics : one?.metrics ?? one?.in_sample) as Full | undefined;
  if (!m) return null;
  const out: Glance = { sharpe: m.sharpe, profit_factor: m.profit_factor ?? null, profit_factor_infinite: m.profit_factor_infinite, max_drawdown_pct: m.max_drawdown_pct ?? null, total_trades: m.total_trades };
  if (!whole && !one?.metrics) out.inSample = true;
  if (s.steps?.length) {
    out.steps = s.steps.length;
    out.passed = s.steps.filter((t) => t.status === "pass").length;
    out.failed = s.steps.some((t) => t.status === "fail");
  }
  if (s.curve && s.curve.length > 1) {
    let sum = 0;
    const all = s.curve.map((t) => (sum += t.pnl)), n = Math.min(48, all.length);
    out.line = Array.from({ length: n }, (_, i) => all[Math.round((i * (all.length - 1)) / (n - 1))]);
  }
  return out;
}
