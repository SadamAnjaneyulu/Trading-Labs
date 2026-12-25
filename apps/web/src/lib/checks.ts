/** The gated tests: the pass mark of the first step, and what a stored result says in words. Pure. */
import type { ChecksResult, CheckRow, CheckStep, DataWindow } from "@/lib/engine";
import { shownBy, type StoredRun } from "@/lib/research/seenDays";
import { underlying } from "@/lib/research/underlying";
import { INDICES } from "@/lib/holdings";

/** What a backtest must show before the harder tests run. The user chose "profit after costs" on 22 Dec 2026. */
export const BACKTEST_RULE = [
  { metric: "return_pct", op: ">", value: 0 },
  { metric: "profit_factor", op: ">", value: 1 },
] as const;

export const STEP_NAMES: Record<CheckStep["key"], string> = {
  backtest: "Backtest",
  lookahead: "Look ahead",
  overfitting: "Overfitting",
  walk_forward: "Walk forward",
  stress: "Costs and slippage doubled",
  held_back: "Final exam",
};

export const STATUS_NAMES: Record<CheckStep["status"] | CheckRow["status"], string> = {
  pass: "Pass", fail: "Fail", not_run: "Not run", not_measured: "Not measured", no_limit: "No limit set", contaminated: "Already seen",
};

export const CHECK_STYLE: Record<CheckStep["status"], string> = {
  pass: "text-gain", fail: "text-loss", not_run: "text-mute", not_measured: "text-caution", contaminated: "text-caution",
};

const CHECK_NAMES: Record<string, string> = {
  total_trades: "Trades", win_rate: "Win rate %", profit_factor: "Profit factor", sharpe: "Sharpe", return_pct: "Return %",
  max_drawdown_pct: "Max drawdown %", trades_per_day: "Trades per day", changed_trades: "Trades that changed when later bars were cut off or changed",
  dsr: "Deflated Sharpe", pbo: "Probability of overfitting", top5: "Share of profit from the 5 best trades %", null: "Beats luck in % of resamples",
  wfe: "Walk forward efficiency", luck: "Luck alone does this well, % of the time",
};

const OPS: Record<string, string> = { ">": "above", ">=": "at least", "<=": "at most" };

const num = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(2));

export function checkText(c: CheckRow): string {
  const name = CHECK_NAMES[c.name] ?? c.name;
  const limit = c.limit == null ? " (no limit set, so not judged)" : ` (needs ${OPS[c.op] ?? c.op} ${num(c.limit)})`;
  const value = c.infinite ? "no losing trade" : c.value == null ? "no value" : num(c.value);
  return `${name}: ${value}${limit}`;
}

export function checksVerdict(r: Pick<ChecksResult, "steps">): { bad: boolean; text: string } {
  const at = (s: CheckStep) => `step ${r.steps.indexOf(s) + 1}, ${STEP_NAMES[s.key]}`;
  const failed = r.steps.filter((s) => s.status === "fail");
  const seen = r.steps.at(-1)?.status === "contaminated" ? " The held back days were seen before, so they prove nothing new." : "";
  if (failed.length) {
    // Only the last failed step can have stopped the run: an earlier one was gone past.
    const stopped = r.steps.slice(r.steps.indexOf(failed.at(-1)!) + 1).every((s) => s.status === "not_run");
    const names = failed.map((s) => `${r.steps.indexOf(s) + 1} (${STEP_NAMES[s.key]})`);
    const list = failed.length === 1 ? at(failed[0]) : `steps ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    if (stopped && failed.at(-1) !== r.steps.at(-1)) {
      return { bad: true, text: `${failed.length === 1 ? "Stopped at" : "Failed"} ${list}. Later tests did not run.` };
    }
    return { bad: true, text: `Failed ${list}.${failed[0] === r.steps.at(-1) ? "" : " You chose to run the later tests anyway."}${seen}` };
  }
  const unmeasured = r.steps.filter((s) => s.status === "not_measured");
  if (unmeasured.length) {
    const closed = r.steps.at(-1)?.status === "not_run" ? ", so the final exam has not opened" : "";
    return { bad: true, text: `${unmeasured.map((s) => STEP_NAMES[s.key]).join(", ")} could not be measured${closed}.${seen}` };
  }
  if (seen) return { bad: true, text: `Steps 1 to 5 passed.${seen}` };
  if (examReady(r)) return { bad: false, text: "Passed steps 1 to 5. The final exam has not been taken." };
  return { bad: false, text: "Passed all six steps. Passing is not proof of an edge; paper trade it next." };
}

const WHY: Record<CheckStep["key"], string> = {
  backtest: "It did not make money after costs on the built-on days.",
  lookahead: "Trades changed when later prices were hidden, so the rule used what it could not have known.",
  overfitting: "The result is not clearly better than luck once every try is counted.",
  walk_forward: "It did not keep working on the later slices of the built-on days.",
  stress: "The profit did not survive doubled costs and slippage.",
  held_back: "It did not hold up on the held back days.",
};

/** Why each failed step failed, from the run's own numbers. Written here because no model is given them. */
export function whyFailed(r: Pick<ChecksResult, "steps" | "report" | "execution">): string[] {
  return r.steps.filter((s) => s.status === "fail").map((s) => {
    const missed = (s.checks ?? []).filter((c) => c.status === "fail").map(checkText).join("; ");
    return `**Why it failed (${STEP_NAMES[s.key]}):** ${WHY[s.key]}${missed ? ` ${missed}.` : ""}${s.key === "backtest" ? costReason(r) : ""}${s.note ? ` ${s.note}` : ""}`;
  });
}

/** Whether commissions turned a gain into a loss, where the run has what it takes to say. */
function costReason(r: Pick<ChecksResult, "report" | "execution">): string {
  const m = r.report?.metrics, x = (r.execution ?? {}) as { contracts?: number; cost_per_contract?: number; fee_pct?: number };
  const costs = (m?.total_trades ?? 0) * (x.cost_per_contract ?? 0) * (x.contracts ?? 1);
  if (!m || typeof m.net_pnl !== "number" || m.net_pnl > 0 || x.fee_pct || !costs) return "";
  const gross = m.net_pnl + costs, n = (v: number) => Math.round(v).toLocaleString("en-US");
  return gross > 0
    ? ` Before commissions it made ${n(gross)}; commissions of ${n(costs)} turned that into a loss.`
    : " It loses money even before commissions, so costs are not the reason.";
}

/** Steps 1 to 5 have all run, passed or gone past, and the final exam has not been taken. */
export const examReady = (r: Pick<ChecksResult, "steps">) => r.steps.at(-1)?.status === "not_run" && r.steps.slice(0, -1).every((s) => s.status !== "not_run");

/** Where a run stopped, and what the user would be choosing by carrying on. Null when only the final exam is left: that has its own choice. */
export function carryOn(r: Pick<ChecksResult, "steps" | "go_past">): { next: CheckStep["key"]; goPast: CheckStep["key"][] } | null {
  const i = r.steps.findIndex((s) => s.status === "not_run");
  if (i < 1 || r.steps[i].key === "held_back") return null;
  const failed = r.steps.slice(0, i).filter((s) => s.status === "fail").map((s) => s.key);
  return { next: r.steps[i].key, goPast: [...new Set([...(r.go_past ?? []), ...failed])] };
}

/**
 * How many earlier runs already showed sessions after is_end, up to the last held back one: those can no longer count as
 * unseen. Looks the out of sample log holds are left to it, so none counts twice. The runs are of this instrument, bulk
 * runs aside, which list theirs.
 */
export function sawAfter(runs: StoredRun[], isEnd: string, instrument: string, heldLast: string): number {
  const [market, symbol = ""] = instrument.split("/"), own = underlying({ market, symbol });
  const bulk = (r: StoredRun) => (r.summary as { kind?: string } | null)?.kind === "bulk";
  return runs.filter((r) => shownBy(r).some((s) =>
    (!bulk(r) || s.instrument === own) && s.first <= heldLast && s.last > isEnd && (!s.cut || s.last >= heldLast))).length;
}

/**
 * A return below -100% is real arithmetic on this desk (a fixed number of contracts, losses added up, nothing
 * compounded) and no account could live through it, so it never goes out without saying so.
 */
export function lossNote(r: Pick<ChecksResult, "report" | "execution">): string | null {
  const m = r.report.metrics;
  if (!((m.return_pct ?? 0) < -100 || (m.max_drawdown_pct ?? 0) > 100)) return null;
  const x = (r.execution ?? {}) as { capital?: number; contracts?: number; cost_per_contract?: number; fee_pct?: number };
  const n = (v: number) => Math.round(v).toLocaleString("en-US");
  const costs = m.total_trades * (x.cost_per_contract ?? 0) * (x.contracts ?? 1);
  const gross = (m.net_pnl ?? 0) + costs;
  return `More than the starting capital was lost. The test trades ${x.contracts ?? 1} contract${(x.contracts ?? 1) === 1 ? "" : "s"} every time and adds the profits and losses up without compounding, on a capital of ${n(x.capital ?? 0)}. A real account would have been wiped out or margin called before the end.` +
    (costs > 0 && !x.fee_pct ? ` Commissions and charges were ${n(costs)} over ${n(m.total_trades)} trades; before them the result is ${gross >= 0 ? "+" : ""}${n(gross)}.` : "");
}

export function summariseChecks(r: ChecksResult, runId?: string): string {
  const m = r.report.metrics;
  const f = (x: number | null | undefined) => (x == null ? "n/a" : num(x));
  const metrics =
    `trades ${m.total_trades}, win rate ${f(m.win_rate)}%, profit factor ${m.profit_factor_infinite ? "no losses" : f(m.profit_factor)}, Sharpe ${f(m.sharpe)}, ` +
    `return ${f(m.return_pct)}%, max drawdown ${f(m.max_drawdown_pct)}%, trades per day ${f(m.trades_per_day)}, deflated Sharpe ${f(r.report.dsr)} over ${r.report.n_trials} tries, ` +
    `probability of overfitting ${r.report.pbo == null ? (r.report.pbo_note ?? "n/a") : `${(r.report.pbo * 100).toFixed(0)}%`}`;
  const regimes = Object.entries(r.report.regimes?.rows ?? {}).map(([k, v]) => `${k}: ${v.total_trades} trades, net ${f(v.net_pnl)}`).join("; ");
  const steps = r.steps.map((s, i) => `${i + 1}. ${STEP_NAMES[s.key]}: ${STATUS_NAMES[s.status]}${s.checks.length ? ` | ${s.checks.map(checkText).join("; ")}` : ""}${s.note ? ` | ${s.note}` : ""}`);
  return `${checksVerdict(r).text}${runId ? ` Run id ${runId}.` : ""}
Version ${r.combination} of ${r.combinations}, ${r.in_sample.first} to ${r.in_sample.last} (${r.in_sample.sessions} sessions), ${r.held_back.sessions} sessions held back.
Metrics: ${metrics}${lossNote(r) ? `\nSay this to the user: ${lossNote(r)}` : ""}
Regimes: ${regimes || "not enough sessions"}
${steps.join("\n")}${examReady(r) ? "\nThe final exam is the user's own press on the run page. Say so, and do not guess its result." : ""}`;
}

export type IdeaInfo = {
  /** What ran, as the engine got it, and which values the idea did not mention. */
  rule: { name: string; params: Record<string, unknown>; filled: string[] };
  instrument: string; bars: string; hours: string | null; window: DataWindow; new_split: boolean; tries: number; warnings: string[];
  settings: { name: string; value: unknown; from: string }[];
  /** The instrument's lock, when this test held back more days than it does. */
  own_split?: string;
  /** The entry and exit as the user put them, so a rule that was misread shows at once. */
  said?: { entry: string; exit: string };
  /** Why the user thinks it happens: who has to trade. */
  because?: string;
};

const isSpotIndex = (instrument: string) => {
  const [market, symbol] = instrument.split("/");
  return (market === "nse" || market === "bse") && symbol in INDICES;
};

const noCommission = (i: IdeaInfo) => {
  const value = (name: string) => Number(i.settings.find((s) => s.name === name)?.value ?? 0);
  return i.settings.some((s) => s.name === "cost_per_contract") && !value("cost_per_contract") && !value("fee_pct");
};

/** What the desk worked out by itself for an idea, in the words both the model and the card use. */
export function ideaLines(i: IdeaInfo): string[] {
  const values = Object.entries(i.rule.params).filter(([k, v]) => !(v === 0 && /^(stop|target)_value$/.test(k)))
    .map(([k, v]) => `${k.replaceAll("_", " ")} ${v}${i.rule.filled.includes(k) ? " (not in the request)" : ""}`);
  const w = i.window, used = w.in_sample.sessions + w.held_back.sessions;
  return [
    ...(i.said ? [`Understood as: in when ${i.said.entry}; out when ${i.said.exit}.`] : []),
    i.because ? `Why it should happen: ${i.because.replace(/\.$/, "")}.` : "No reason was given for why this should happen. Without one, a pass can be a pattern that does not repeat.",
    `Rule tested: ${i.rule.name.replaceAll("_", " ")}${values.length ? `, ${values.join(", ")}` : ""}.`,
    `Data: ${w.available.first} to ${w.available.last}, ${w.available.sessions} sessions of ${i.instrument}, ${i.bars} bars${i.hours ? `, ${i.hours}` : ""}.${used < w.available.sessions ? ` ${used} of them are used, the most this test can read around the split.` : ""}`,
    `Split: built on ${w.in_sample.first} to ${w.in_sample.last} (${w.in_sample.sessions} sessions). Held back ${w.held_back.first} to ${w.held_back.last} (${w.held_back.sessions}). ${i.own_split ? `A split given for this test only; other ideas on ${i.instrument} are held back from ${i.own_split}.` : `${i.new_split ? "This split now stays for every idea" : "The same split as every idea"} on ${i.instrument}.`}`,
    ...(noCommission(i) ? [`No commission or fee is on file for ${i.instrument}, so none was charged: every result here is before commissions.`] : []),
    ...(i.instrument.startsWith("binance-perp/") ? ["Perpetual funding payments are not charged in these results."] : []),
    ...(isSpotIndex(i.instrument) ? ["This tests the index itself, which cannot be bought or sold. No futures basis or roll is in it, and no option is priced."] : []),
    `Try ${i.tries} on ${i.instrument}, counting every bar size. The deflated Sharpe gets stricter with each try.`,
  ];
}

export function summariseIdea(i: IdeaInfo): string {
  const settings = i.settings.map((s) => `${s.name.replaceAll("_", " ")} ${s.value} (${s.from})`).join(", ");
  return [...ideaLines(i), `Settings: ${settings}.`, ...(i.warnings.length ? [`Code warnings: ${i.warnings.join("; ")}`] : [])].join("\n");
}
