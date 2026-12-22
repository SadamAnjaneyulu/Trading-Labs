/** Changing a stored test: what its form starts with, and the request the edited form makes. Pure, unit tested. */
import { gridSize } from "@/lib/research/grid";
import { barMinutes } from "@/lib/research/idea";

type Scalar = string | number | boolean;
export type Params = Record<string, Scalar | Scalar[]>;

/** Everything a run needs to be tested again with changes. */
export type EditPlan = {
  market: string; symbol: string; timeframe: string; hours?: string; start?: string; end?: string;
  /** Only a split this run was given. The desk's own split comes from the instrument. */
  isEnd?: string;
  template?: string; code?: string; params: Params;
  /** Costs as the run used them, to show. */
  execution: Record<string, unknown>;
  /** The settings that came from a person or the agent. The rest are worked out again, from the same sources. */
  given: Record<string, unknown>;
};
type Run = { grid?: unknown; dataset: unknown; summary: unknown };

const bars = (q: { timeframe?: unknown; resample_minutes?: unknown }) => (typeof q.resample_minutes === "number" ? `${q.resample_minutes}m` : String(q.timeframe ?? ""));
const text = (x: unknown) => (typeof x === "string" && x ? x : undefined);

/** `locked`: the instrument has held back days. Null for a run that is not a strategy with rules, such as a time of day study: that one is changed in words. */
export function editPlan(run: Run, version?: number, locked = true): EditPlan | null {
  const ds = (run.dataset ?? {}) as { request?: Record<string, unknown>; sources?: Record<string, string>; code?: string; held_end?: string | null };
  const s = (run.summary ?? {}) as { kind?: string; params?: Params; is_idea?: boolean; rows?: { params?: Params }[] };
  const q = ds.request;
  if (!q || !["backtest", "validation", "checks", "code", "code_grid"].includes(s.kind ?? "")) return null;
  const code = text(q.code) ?? text(ds.code), template = text(q.template);
  if (!code && !template) return null;
  const picked = version ? s.rows?.[version - 1]?.params : undefined;
  if (version && !picked) return null;
  const execution = (q.execution ?? {}) as Record<string, unknown>;
  // A checks run of a grid tested one version, and its result names it.
  const stored = picked ?? (s.kind === "checks" ? s.params : undefined) ?? ((q.params ?? {}) as Params);
  // The database does not keep the order of keys, so a template's come back in the order of its names.
  const at = (k: string) => (k in PARAM_NAMES ? Object.keys(PARAM_NAMES).indexOf(k) : 99);
  const params = template ? Object.fromEntries(Object.entries(stored).sort(([x], [y]) => at(x) - at(y))) : stored;
  // With held back days, a plain backtest or a search stops where they begin, so its end is not the end of the test.
  const whole = s.kind === "checks" || s.kind === "validation";
  return {
    market: String(q.market ?? ""), symbol: String(q.symbol ?? ""), timeframe: bars(q), hours: text(q.hours), start: text(q.start),
    end: whole ? text(q.end) : text(ds.held_end) ?? (locked ? undefined : text(q.end)), isEnd: text(q.is_end),
    ...(code ? { code } : { template }), params, execution,
    given: ds.sources ? Object.fromEntries(Object.entries(execution).filter(([k]) => ds.sources![k] === "given in the request")) : execution,
  };
}

/** Choices for the parts of a template that are not numbers. */
export const CHOICES: Record<string, [Scalar, string][]> = {
  direction: [["both", "Both ways"], ["long", "Long only"], ["short", "Short only"]],
  mode: [["follow", "Trade with the gap"], ["fade", "Trade against the gap"]],
  stop_type: [["none", "No stop"], ["points", "Points"], ["pct", "% of price"], ["range", "Other side of the range"]],
  target_type: [["none", "No target"], ["points", "Points"], ["pct", "% of price"], ["r", "Times the risk"]],
  intraday: [[true, "Close the same day"], [false, "Hold overnight"]],
};
export const choicesFor = (key: string, template?: string) => (template ? CHOICES[key]?.filter(([v]) => v !== "range" || template === "opening_range_breakout") : undefined);

export const PARAM_NAMES: Record<string, string> = {
  range_bars: "Opening range, in bars", gap_pct: "Smallest gap, %", mode: "Which way", fast: "Fast average, bars", slow: "Slow average, bars",
  period: "RSI period, bars", lower: "Buy when RSI falls below", upper: "Sell when RSI rises above", exit_level: "Close when RSI is back at",
  direction: "Direction", stop_type: "Stop loss", stop_value: "Stop size", target_type: "Profit target", target_value: "Target size", intraday: "At the session end",
};

const MAX_VALUES = 500;
const tidy = (x: number) => Number(x.toPrecision(12));

/** "3", "3, 5, 8" or "5 to 50 step 5". Numbers when the first test used a number, else the words themselves. */
export function parseValues(input: string, like: Scalar): { values: Scalar[] } | { error: string } {
  const parts = input.split(",").map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return { error: "Give at least one value." };
  const out: Scalar[] = [];
  for (const part of parts) {
    if (typeof like === "string") { out.push(part); continue; }
    if (typeof like === "boolean") {
      if (!/^(true|false|yes|no)$/i.test(part)) return { error: `${part} is not yes or no.` };
      out.push(/^(true|yes)$/i.test(part));
      continue;
    }
    const range = /^(-?[\d.]+)\s*to\s*(-?[\d.]+)\s*(?:step|by|every)\s*([\d.]+)$/i.exec(part);
    if (!range) {
      const n = Number(part);
      if (!Number.isFinite(n)) return { error: /\bto\b/i.test(part) ? `Say the step of ${part}, for example 5 to 50 step 5.` : `${part} is not a number.` };
      out.push(n);
      continue;
    }
    const [from, to, step] = range.slice(1).map(Number);
    if (![from, to, step].every(Number.isFinite) || step <= 0 || to < from) return { error: `${part} is not a range from low to high.` };
    const n = Math.floor((to - from) / step + 1e-9) + 1;
    if (n > MAX_VALUES) return { error: `${part} has ${n} values. The most is ${MAX_VALUES}.` };
    for (let i = 0; i < n; i++) out.push(tidy(from + i * step));
  }
  if (new Set(out).size !== out.length) return { error: "The same value is there twice." };
  return { values: out };
}

export const showValues = (v: Scalar | Scalar[]) => (Array.isArray(v) ? v : [v]).join(", ");

const list = (v: Scalar | Scalar[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** A size means nothing without its stop or target, so it is not asked for and stays at one value. */
export const sizeIdle = (key: string, params: Params) => {
  const type = key === "stop_value" ? "stop_type" : key === "target_value" ? "target_type" : null;
  return type !== null && type in params && list(params[type]).every((t) => t === "none" || (type === "stop_type" && t === "range"));
};

/** Versions that trade exactly like another one, because the size they change belongs to no stop or no target. */
export function sameVersions(params: Params): number {
  const total = gridSize(params);
  const distinct = (type: string, value: string) => {
    const types = list(params[type]), sizes = Math.max(1, list(params[value]).length);
    if (!types.length) return sizes;
    return types.reduce<number>((n, t) => n + (t === "none" || (type === "stop_type" && t === "range") ? 1 : sizes), 0);
  };
  const all = (type: string, value: string) => Math.max(1, list(params[type]).length) * Math.max(1, list(params[value]).length);
  // With a target in R the stop size of a range stop still does nothing, so the two parts stay independent.
  return total - (total / all("stop_type", "stop_value") / all("target_type", "target_value")) * distinct("stop_type", "stop_value") * distinct("target_type", "target_value");
}

const SHORT: Record<string, string> = {
  range_bars: "range bars", gap_pct: "gap %", fast: "fast", slow: "slow", period: "RSI", lower: "below", upper: "above", exit_level: "exit",
  both: "both ways", long: "long only", short: "short only", follow: "with the gap", fade: "against the gap", true: "same day", false: "overnight",
};
const few = (v: Scalar[]) => (v.length > 4 ? `${v[0]} to ${v.at(-1)} (${v.length} values)` : v.join("/"));

/** The rules in one line, so runs with the same name can be told apart in a list. */
export function ruleLine(p: Pick<EditPlan, "template" | "code" | "params">): string {
  const size = (k: string, unit: Scalar) => `${few(list(p.params[k]))}${unit === "pct" ? "%" : unit === "r" ? " x risk" : " points"}`;
  const part = (k: string): string | null => {
    const v = list(p.params[k]);
    if (!p.template) return `${k} ${few(v)}`;
    if (k === "stop_value" || k === "target_value") return null;
    if (k === "stop_type" || k === "target_type") {
      const name = k === "stop_type" ? "stop" : "target";
      return v.map((t) => (t === "none" ? `no ${name}` : t === "range" ? "stop at the range" : `${name} ${size(`${name}_value`, t)}`)).join(" or ");
    }
    if (CHOICES[k]) return v.map((x) => SHORT[String(x)] ?? String(x)).join(" or ");
    return `${SHORT[k] ?? k} ${few(v)}`;
  };
  return Object.keys(p.params).map(part).filter(Boolean).join(", ");
}

export type EditForm = {
  market: string; symbol: string; timeframe: string; start: string; end: string; code?: string; params: Params;
  cost_per_contract: string; slippage_points: string; fee_pct: string;
};
export const COST_FIELDS = ["cost_per_contract", "slippage_points", "fee_pct"] as const;

export const formOf = (p: EditPlan): EditForm => ({
  market: p.market, symbol: p.symbol, timeframe: p.timeframe, start: p.start?.slice(0, 10) ?? "", end: p.end?.slice(0, 10) ?? "", code: p.code, params: p.params,
  cost_per_contract: String(p.execution.cost_per_contract ?? ""), slippage_points: String(p.execution.slippage_points ?? ""), fee_pct: String(p.execution.fee_pct ?? ""),
});

/** The test_idea request of an edited form. What was not touched stays exactly as the first run had it. */
export function editRequest(p: EditPlan, f: EditForm, locked: boolean): { args: Record<string, unknown> } | { error: string } {
  const moved = f.symbol.trim().toUpperCase() !== p.symbol.toUpperCase() || f.market.trim().toLowerCase() !== p.market.toLowerCase();
  if (!f.symbol.trim() || !f.market.trim()) return { error: "Give the market and the instrument." };
  if (f.timeframe !== p.timeframe && !barMinutes(f.timeframe)) return { error: `${f.timeframe} is not a bar size. Use one like 5m, 15m or 1h.` };
  // Lot size, costs and capital belong to an instrument, so another one brings its own.
  const execution: Record<string, unknown> = moved ? {} : { ...p.given };
  const before = formOf(p);
  for (const k of COST_FIELDS) {
    if (f[k].trim() === before[k]) continue;
    const n = Number(f[k]);
    if (!f[k].trim()) { delete execution[k]; continue; }
    if (!Number.isFinite(n) || n < 0) return { error: `${f[k]} is not a cost.` };
    execution[k] = n;
  }
  const date = (now: string, was?: string) => (was && now === was.slice(0, 10) ? was : now || undefined);
  // A search runs every pair, so one pair that cannot trade stops all of it.
  for (const [low, high] of [["fast", "slow"], ["lower", "exit_level"], ["exit_level", "upper"]]) {
    const a = list(f.params[low]).map(Number), b = list(f.params[high]).map(Number);
    if (p.template && a.length && b.length && Math.max(...a) >= Math.min(...b))
      return { error: `Every value of "${PARAM_NAMES[low]}" must be below every value of "${PARAM_NAMES[high]}", because all pairs are tested.` };
  }
  const params = Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, sizeIdle(k, f.params) ? list(v)[0] : v]));
  return {
    args: {
      market: f.market.trim(), symbol: f.symbol.trim(), timeframe: f.timeframe.trim(), ...(p.hours && !moved ? { hours: p.hours } : {}),
      start: date(f.start, p.start), end: date(f.end, p.end), ...(p.isEnd && !locked && !moved ? { is_end: p.isEnd } : {}),
      ...(p.code !== undefined ? { code: f.code } : { template: p.template }), params, execution,
    },
  };
}

/** What differs between two runs, in words, for the page of the newer one. */
export function changes(a: EditPlan, b: EditPlan): string[] {
  const out: string[] = [];
  const say = (name: string, x: string, y: string) => { if (x !== y) out.push(`${name}: ${x || "none"} to ${y || "none"}`); };
  say("Instrument", `${a.market}/${a.symbol}`, `${b.market}/${b.symbol}`);
  say("Bars", a.timeframe, b.timeframe);
  say("From", a.start?.slice(0, 10) ?? "", b.start?.slice(0, 10) ?? "");
  const wide = (v: Params[string] | undefined) => { const l = list(v); return l.length > 6 ? `${l.length} values from ${l[0]} to ${l.at(-1)}` : l.join(", "); };
  for (const k of new Set([...Object.keys(a.params), ...Object.keys(b.params)]))
    if (!(sizeIdle(k, a.params) && sizeIdle(k, b.params))) say(PARAM_NAMES[k] ?? k, wide(a.params[k]), wide(b.params[k]));
  if ((a.code ?? "") !== (b.code ?? "")) out.push("The code");
  if (a.market === b.market && a.symbol === b.symbol)
    for (const [k, name] of [["cost_per_contract", "Cost per contract"], ["slippage_points", "Slippage in points"], ["fee_pct", "Fee %"]] as const)
      say(name, String(a.execution[k] ?? 0), String(b.execution[k] ?? 0));
  return out;
}

/** The test in words for the agent, with the change the user wrote. No earlier result goes with it. */
export function changePrompt(label: string, runId: string, p: EditPlan | null, change: string): string {
  const head = p && (p.template || (p.code?.length ?? 0) <= 4000)
    ? [`Test it as a new idea.`, `Instrument: ${p.market}/${p.symbol}, ${p.timeframe} bars.`,
       p.template ? `Now: template ${p.template}, ${Object.entries(p.params).map(([k, v]) => `${k}=${showValues(v)}`).join(", ")}.` : `Now: this code with ${Object.entries(p.params).map(([k, v]) => `${k}=${showValues(v)}`).join(", ") || "no parameters"}.\n${p.code}`]
    : [`Take stored run ${runId} ("${label}") and run it again with a change.`];
  // The change comes first, because the first line names the chat.
  return [`Change my strategy: ${change.trim()}`, ...head].join("\n");
}
